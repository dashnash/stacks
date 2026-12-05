import * as path from 'node:path';
import * as cdk from 'aws-cdk-lib';
import * as apigw from 'aws-cdk-lib/aws-apigatewayv2';
import * as appsync from 'aws-cdk-lib/aws-appsync';
import * as integrations from 'aws-cdk-lib/aws-apigatewayv2-integrations';
import * as acm from 'aws-cdk-lib/aws-certificatemanager';
import * as cloudfront from 'aws-cdk-lib/aws-cloudfront';
import * as origins from 'aws-cdk-lib/aws-cloudfront-origins';
import * as cloudwatch from 'aws-cdk-lib/aws-cloudwatch';
import * as dynamodb from 'aws-cdk-lib/aws-dynamodb';
import * as ec2 from 'aws-cdk-lib/aws-ec2';
import * as ecs from 'aws-cdk-lib/aws-ecs';
import * as iam from 'aws-cdk-lib/aws-iam';
import * as lambda from 'aws-cdk-lib/aws-lambda';
import * as nodejs from 'aws-cdk-lib/aws-lambda-nodejs';
import * as logs from 'aws-cdk-lib/aws-logs';
import * as route53 from 'aws-cdk-lib/aws-route53';
import * as targets from 'aws-cdk-lib/aws-route53-targets';
import * as s3 from 'aws-cdk-lib/aws-s3';
import * as s3assets from 'aws-cdk-lib/aws-s3-assets';
import * as s3deploy from 'aws-cdk-lib/aws-s3-deployment';
import * as secretsmanager from 'aws-cdk-lib/aws-secretsmanager';
import * as ssm from 'aws-cdk-lib/aws-ssm';
import type { Construct } from 'constructs';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { gameServerSettings, hasModule, secretParameterName, type AppManifest } from '@stacks/manifest';
import {
  aasaRoute,
  appOrigin,
  authOrigin,
  bootstrapQualifier,
  envTag,
  GAME_PORT_MAX,
  GAME_PORT_MIN,
  gameClusterName,
  platformSecretsPrefix,
  ssmNames,
  stackName,
  STAGING_BOUNDARY_NAME,
  type EnvConfig,
  type EnvName,
} from './config';
import { appBaselineCsp, buildCsp, injectCspMeta, metaCsp } from './csp';
import { bundleGameServer, gameBootstrapCommand, GAME_SERVER_IMAGE } from './game-bundle';
import { apiLogRetentionDays } from '@stacks/manifest/monitoring';
import { addApiMetricFilters, logGroupName } from './monitoring';
import { addRouteThrottles, APP_ROUTE_THROTTLES } from './throttles';

/**
 * CloudFront viewer-request function: every extension-less path serves index.html; files (with a
 * dot) are served as-is. Apps route with #hashes, so nothing more is needed.
 */
/** How long a content bucket keeps overwritten or deleted object versions (#97). */
export const CONTENT_NONCURRENT_DAYS = 90;

export const siteRouterCode = (env?: EnvConfig) => `
function handler(event) {
  var request = event.request;${env ? aasaRoute(env) : ''}
  if (request.uri.split('/').pop().indexOf('.') === -1) request.uri = '/index.html';
  return request;
}`;
/** The router without the iOS association file. */
export const SITE_ROUTER_CODE = siteRouterCode();

/** Requests per second (steady, burst) each app's API accepts across all callers. */
export const API_RATE_LIMIT = 25;
export const API_BURST_LIMIT = 50;

/**
 * The Event API's onPublish handler (APPSYNC_JS): drops any event over 4 KB, whoever sent it (the
 * SDKs never send one; this stops a hand-made client). Channel access is the Lambda authorizer's.
 */
export const REALTIME_ON_PUBLISH_CODE = `export function onPublish(ctx) {
  return ctx.events.filter((e) => JSON.stringify(e.payload).length <= 4096);
}
`;

/** Every HTML file of a built site outside `assets/`, as `/`-separated paths relative to it, sorted. */
export function htmlPages(dir: string, prefix = ''): string[] {
  return readdirSync(path.join(dir, prefix), { withFileTypes: true })
    .flatMap((e) => {
      const rel = prefix ? `${prefix}/${e.name}` : e.name;
      if (e.isDirectory()) return rel === 'assets' ? [] : htmlPages(dir, rel);
      return e.name.toLowerCase().endsWith('.html') ? [rel] : [];
    })
    .sort();
}

/**
 * Documents in a built site that wouldn't get the app's CSP <meta> (#203): `.htm`/`.xhtml` pages
 * (rename them `.html`) and any HTML under `assets/`. By name and path only. Empty when there are none.
 */
export function scriptlessPagesCheck(dir: string, prefix = ''): string[] {
  if (!existsSync(path.join(dir, prefix))) return [];
  return readdirSync(path.join(dir, prefix), { withFileTypes: true }).flatMap((e) => {
    const rel = prefix ? `${prefix}/${e.name}` : e.name;
    if (e.isDirectory()) return scriptlessPagesCheck(dir, rel);
    const ext = path.extname(e.name).toLowerCase();
    if (['.htm', '.xhtml', '.xht', '.shtml'].includes(ext)) return [`${rel} (name it .html)`];
    if (ext === '.html' && rel.startsWith('assets/')) return [`${rel} (move it out of assets/)`];
    return [];
  });
}

/** The app channel namespace (the SDK's REALTIME_NAMESPACE). */
const REALTIME_NAMESPACE = 'app';

export interface AppStackProps {
  manifest: AppManifest;
  envName: EnvName;
  env: EnvConfig;
  region: string;
  /** Monorepo root (for bundling and the lockfile). */
  repoRoot: string;
  /** The app's folder, e.g. `<repo>/apps/book-club`. Its `api/index.ts` and `web/dist` are used. */
  appDir: string;
  /** Overrides for tests. */
  webDistPath?: string;
  apiEntry?: string;
  /** Override for tests: the folder uploaded to the content bucket. */
  contentDir?: string;
  /** Extra environment variables for the app's Lambda. */
  environment?: Record<string, string>;
  /** The commit being deployed, stamped on every log line (`STACKS_BUILD_SHA`). The deploy workflows pass it. */
  buildSha?: string;
}

/** The container in a game server task (RunTask overrides name it). */
export const GAME_CONTAINER_NAME = 'game';
/** A game server task alive this long trips the app's alarm. */
export const GAME_ALARM_AFTER_HOURS = 3;
/**
 * Everything one app needs, from its manifest: a private S3 site behind CloudFront at
 * `<slug>.<rootDomain>`, its API on the same origin at `/api/*`, one Lambda, one DynamoDB single
 * table, and its credential for the Platform API. App folders normally contain no infra code.
 */
export class AppStack extends cdk.Stack {
  readonly table: dynamodb.Table;
  readonly handler: nodejs.NodejsFunction;
  readonly distribution: cloudfront.Distribution;
  readonly siteUrl: string;
  /** The app's AppSync Event API (manifest module `realtime`). */
  readonly eventApi?: appsync.EventApi;

  constructor(scope: Construct, props: AppStackProps) {
    const { manifest, envName, env } = props;
    super(scope, stackName(envName, 'app', manifest.slug), {
      env: { account: process.env.CDK_DEFAULT_ACCOUNT, region: props.region },
      synthesizer: new cdk.DefaultStackSynthesizer({ qualifier: bootstrapQualifier(envName) }),
      description: `Stacks app "${manifest.name}" (${envName})`,
    });
    if (props.region !== 'us-east-1') throw new Error('Stacks deploys to us-east-1 (CloudFront certificates must live there)');

    const isProd = envName === 'production';
    const slug = manifest.slug;
    const tag = envTag(envName);
    // What every log line is stamped with (@stacks/api `log`).
    const logEnv = { STACKS_ENV_TAG: tag, STACKS_APP_SLUG: slug, ...(props.buildSha ? { STACKS_BUILD_SHA: props.buildSha } : {}) };
    const origin = appOrigin(env, slug);
    const auth = authOrigin(env);
    cdk.Tags.of(this).add('stacks:env', envName);
    cdk.Tags.of(this).add('stacks:app', slug);
    if (!isProd) iam.PermissionsBoundary.of(this).apply(iam.ManagedPolicy.fromManagedPolicyName(this, 'Boundary', STAGING_BOUNDARY_NAME));

    // 1. Data: one single table (PK/SK, GSI1, TTL on expiresAt for sessions).
    this.table = new dynamodb.Table(this, 'Table', {
      partitionKey: { name: 'PK', type: dynamodb.AttributeType.STRING },
      sortKey: { name: 'SK', type: dynamodb.AttributeType.STRING },
      billingMode: dynamodb.BillingMode.PAY_PER_REQUEST,
      // Both environments (#97): staging too, so restores are rehearsed on the real path (docs/RESTORE.md).
      pointInTimeRecoverySpecification: { pointInTimeRecoveryEnabled: true },
      removalPolicy: isProd ? cdk.RemovalPolicy.RETAIN : cdk.RemovalPolicy.DESTROY,
      timeToLiveAttribute: 'expiresAt',
    });
    this.table.addGlobalSecondaryIndex({
      indexName: 'GSI1',
      partitionKey: { name: 'GSI1PK', type: dynamodb.AttributeType.STRING },
      sortKey: { name: 'GSI1SK', type: dynamodb.AttributeType.STRING },
    });

    // 2. The app's credential for the Platform API; the platform reads it to check calls.
    const credential = new secretsmanager.Secret(this, 'PlatformCredential', {
      secretName: `stacks-${envTag(envName)}-app-${slug}-credential`,
      description: `Credential ${slug} presents to the Stacks Platform API`,
      generateSecretString: { passwordLength: 48, excludePunctuation: true },
    });

    // 3. The API Lambda.
    const webBucket = new s3.Bucket(this, 'WebBucket', {
      blockPublicAccess: s3.BlockPublicAccess.BLOCK_ALL,
      enforceSSL: true,
      removalPolicy: cdk.RemovalPolicy.DESTROY,
      autoDeleteObjects: true,
    });
    const apiLogs = new logs.LogGroup(this, 'ApiLogs', {
      logGroupName: logGroupName(tag, slug),
      // RetentionDays' values are the day counts (ONE_MONTH = 30, ONE_WEEK = 7).
      retention: apiLogRetentionDays(tag) as number as logs.RetentionDays,
      removalPolicy: cdk.RemovalPolicy.DESTROY,
    });
    addApiMetricFilters(this, apiLogs, tag);
    this.handler = new nodejs.NodejsFunction(this, 'ApiHandler', {
      runtime: lambda.Runtime.NODEJS_22_X,
      architecture: lambda.Architecture.ARM_64,
      entry: props.apiEntry ?? path.join(props.appDir, 'api/index.ts'),
      handler: 'handler',
      projectRoot: props.repoRoot,
      depsLockFilePath: path.join(props.repoRoot, 'package-lock.json'),
      memorySize: 512,
      timeout: cdk.Duration.seconds(20),
      // Named, so the environment's dashboard and saved queries can find it; JSON, so each line
      // the SDK writes is a queryable object (packages/infra/src/monitoring.ts).
      logGroup: apiLogs,
      loggingFormat: lambda.LoggingFormat.JSON,
      bundling: { minify: true, sourceMap: true, target: 'node22' },
      environment: {
        ...logEnv,
        TABLE_NAME: this.table.tableName,
        STACKS_APP_ORIGIN: origin,
        STACKS_AUTH_ORIGIN: auth,
        STACKS_PLATFORM_URL: `${auth}/api`,
        STACKS_APP_SECRET_ARN: credential.secretArn,
        ...(props.env.maintenance ? { STACKS_MAINTENANCE: '1' } : {}),
        NODE_OPTIONS: '--enable-source-maps',
        ...props.environment,
      },
    });
    this.table.grantReadWriteData(this.handler);
    credential.grantRead(this.handler);

    // Secrets the manifest declares: SecureString parameters an admin puts in by hand (never in
    // git or CI). The app may read only its own, under /stacks/<env>/secrets/<slug>/.
    if (manifest.secrets?.length) {
      const prefix = secretParameterName(envTag(envName), slug, '');
      this.handler.addEnvironment('STACKS_SECRETS_PREFIX', prefix);
      this.handler.addToRolePolicy(
        new iam.PolicyStatement({
          actions: ['ssm:GetParameter'],
          resources: [cdk.Stack.of(this).formatArn({ service: 'ssm', resource: 'parameter', resourceName: `${prefix.slice(1)}*` })],
        }),
      );
      // SecureStrings use the account's aws/ssm key; decrypting is allowed only through SSM.
      this.handler.addToRolePolicy(
        new iam.PolicyStatement({
          actions: ['kms:Decrypt'],
          resources: ['*'],
          conditions: { StringEquals: { 'kms:ViaService': `ssm.${cdk.Stack.of(this).region}.amazonaws.com` } },
        }),
      );
    }

    // contentPacks: a private bucket for media the app serves through short-lived links. Files in
    // apps/<slug>/content/ are uploaded on deploy; nothing is ever pruned, so media added
    // outside git (e.g. photos of people, uploaded through the app) stays. The Lambda can write
    // and delete there too (`contentStore().put/delete`).
    if (hasModule(manifest, 'contentPacks')) {
      // It holds the only copy of members' photos (#97): keep overwritten and deleted versions for
      // 90 days (restores: docs/RESTORE.md).
      const content = new s3.Bucket(this, 'ContentBucket', {
        blockPublicAccess: s3.BlockPublicAccess.BLOCK_ALL,
        enforceSSL: true,
        versioned: true,
        lifecycleRules: [
          {
            id: 'ExpireOldVersions',
            noncurrentVersionExpiration: cdk.Duration.days(CONTENT_NONCURRENT_DAYS),
            // Once a deleted key's old versions expire, its delete marker goes too.
            expiredObjectDeleteMarker: true,
            abortIncompleteMultipartUploadAfter: cdk.Duration.days(7),
          },
        ],
        removalPolicy: isProd ? cdk.RemovalPolicy.RETAIN : cdk.RemovalPolicy.DESTROY,
        autoDeleteObjects: !isProd,
      });
      content.grantReadWrite(this.handler);
      this.handler.addEnvironment('CONTENT_BUCKET', content.bucketName);
      const contentDir = props.contentDir ?? path.join(props.appDir, 'content');
      if (existsSync(contentDir)) {
        new s3deploy.BucketDeployment(this, 'DeployContent', {
          sources: [s3deploy.Source.asset(contentDir, { exclude: ['*.md', '.*'] })],
          destinationBucket: content,
          prune: false,
          memoryLimit: 512,
        });
      }
      new cdk.CfnOutput(this, 'ContentBucketName', { value: content.bucketName });
    }

    // realtime: the app's own AppSync Event API. Browsers connect with short-lived tokens from the
    // app's POST /api/realtime/token, checked by a small Lambda authorizer (every connect,
    // subscribe and publish, never cached); the API Lambda publishes with IAM. One namespace.
    const gameServerOn = hasModule(manifest, 'gameServer');
    let realtimeHost: string | undefined;
    let realtimeConfig: Record<string, string> = {};
    if (hasModule(manifest, 'realtime')) {
      const key = new secretsmanager.Secret(this, 'RealtimeKey', {
        secretName: `stacks-${envTag(envName)}-app-${slug}-realtime-key`,
        description: `Signs ${slug}'s realtime tokens (the API mints them, the Event API's authorizer checks them)`,
        generateSecretString: { passwordLength: 64, excludePunctuation: true },
      });
      const authorizer = new nodejs.NodejsFunction(this, 'RealtimeAuthorizer', {
        runtime: lambda.Runtime.NODEJS_22_X,
        architecture: lambda.Architecture.ARM_64,
        entry: path.join(props.repoRoot, 'packages/api/src/realtime-authorizer.ts'),
        handler: 'handler',
        projectRoot: props.repoRoot,
        depsLockFilePath: path.join(props.repoRoot, 'package-lock.json'),
        memorySize: 256,
        timeout: cdk.Duration.seconds(5),
        logGroup: new logs.LogGroup(this, 'RealtimeAuthorizerLogs', {
          logGroupName: logGroupName(tag, slug, 'realtime-authorizer'),
          retention: isProd ? logs.RetentionDays.ONE_MONTH : logs.RetentionDays.ONE_WEEK,
          removalPolicy: cdk.RemovalPolicy.DESTROY,
        }),
        loggingFormat: lambda.LoggingFormat.JSON,
        bundling: { minify: true, sourceMap: true, target: 'node22' },
        environment: { ...logEnv, STACKS_REALTIME_KEY_ARN: key.secretArn, STACKS_REALTIME_NAMESPACE: REALTIME_NAMESPACE, NODE_OPTIONS: '--enable-source-maps' },
      });
      key.grantRead(authorizer);
      key.grantRead(this.handler);

      const eventApi = new appsync.EventApi(this, 'EventApi', {
        apiName: `stacks-${envTag(envName)}-${slug}`,
        authorizationConfig: {
          authProviders: [
            { authorizationType: appsync.AppSyncAuthorizationType.IAM },
            // No result caching: a token names exact channels, so each request is checked on its own.
            { authorizationType: appsync.AppSyncAuthorizationType.LAMBDA, lambdaAuthorizerConfig: { handler: authorizer, resultsCacheTtl: cdk.Duration.seconds(0) } },
          ],
          // Browsers connect and subscribe with tokens (Lambda). With the gameServer module the
          // room's server also does, with IAM: only its task role is granted that.
          connectionAuthModeTypes: [...(gameServerOn ? [appsync.AppSyncAuthorizationType.IAM] : []), appsync.AppSyncAuthorizationType.LAMBDA],
          defaultSubscribeAuthModeTypes: [...(gameServerOn ? [appsync.AppSyncAuthorizationType.IAM] : []), appsync.AppSyncAuthorizationType.LAMBDA],
          defaultPublishAuthModeTypes: [appsync.AppSyncAuthorizationType.IAM, appsync.AppSyncAuthorizationType.LAMBDA],
        },
      });
      const namespace = eventApi.addChannelNamespace(REALTIME_NAMESPACE, {
        channelNamespaceName: REALTIME_NAMESPACE,
        code: appsync.Code.fromInline(REALTIME_ON_PUBLISH_CODE),
      });
      // HTTP publish (SigV4) from the API Lambda: this API's namespace only.
      namespace.grantPublish(this.handler);
      eventApi.grantConnect(this.handler);
      this.handler.addEnvironment('STACKS_REALTIME_HTTP_HOST', eventApi.httpDns);
      this.handler.addEnvironment('STACKS_REALTIME_WS_HOST', eventApi.realtimeDns);
      this.handler.addEnvironment('STACKS_REALTIME_NAMESPACE', REALTIME_NAMESPACE);
      this.handler.addEnvironment('STACKS_REALTIME_KEY_ARN', key.secretArn);
      realtimeHost = eventApi.realtimeDns;
      realtimeConfig = { http: `https://${eventApi.httpDns}/event`, realtime: `wss://${eventApi.realtimeDns}/event/realtime` };
      this.eventApi = eventApi;
      new cdk.CfnOutput(this, 'RealtimeEndpoint', { value: realtimeConfig.realtime! });
    }

    // gameServer: one Fargate task per room, started and stopped by the API Lambda, on the
    // platform's shared cluster and public subnets (a public IP per task; no load balancer, no NAT,
    // nothing running while nobody plays). Players reach it over WebRTC data channels on a fixed
    // UDP port range; the realtime module above carries the signaling.
    if (hasModule(manifest, 'gameServer')) {
      if (!this.eventApi) throw new Error(`${slug}: the "gameServer" module needs "realtime" in "modules" too`);
      const settings = gameServerSettings(manifest);
      const tag = envTag(envName);
      const game = ssmNames(envName).game;
      const vpcId = ssm.StringParameter.valueForStringParameter(this, game.vpcId);
      const subnetIds = ssm.StringParameter.valueForStringParameter(this, game.subnetIds);
      const clusterArn = ssm.StringParameter.valueForStringParameter(this, game.clusterArn);
      const alarmTopicArn = ssm.StringParameter.valueForStringParameter(this, game.alarmTopicArn);

      const gameKey = new secretsmanager.Secret(this, 'GameKey', {
        secretName: `stacks-${tag}-app-${slug}-game-key`,
        description: `Signs ${slug}'s game join tickets (the API mints them, the room's game server checks them)`,
        generateSecretString: { passwordLength: 64, excludePunctuation: true },
      });

      // The game itself: one bundled file in the bootstrap's asset bucket (built at synth, like
      // the Lambda's code; uploaded only when it changes). The task fetches it at start through a
      // short-lived link the API signs (see game-bundle.ts).
      const gameBundle = new s3assets.Asset(this, 'GameServerBundle', {
        path: path.join(props.appDir, 'game'),
        assetHashType: cdk.AssetHashType.OUTPUT,
        bundling: {
          // Never used: bundling is local (esbuild, as for the Lambdas). Required by the type.
          image: cdk.DockerImage.fromRegistry('scratch'),
          outputType: cdk.BundlingOutput.SINGLE_FILE,
          local: {
            tryBundle: (outputDir) => {
              bundleGameServer({ repoRoot: props.repoRoot, appDir: props.appDir, outfile: path.join(outputDir, 'server.mjs') });
              return true;
            },
          },
        },
      });

      const gameLogs = new logs.LogGroup(this, 'GameServerLogs', {
        logGroupName: logGroupName(tag, slug, 'game-server'),
        retention: isProd ? logs.RetentionDays.ONE_MONTH : logs.RetentionDays.ONE_WEEK,
        removalPolicy: cdk.RemovalPolicy.DESTROY,
      });
      const taskDefinition = new ecs.FargateTaskDefinition(this, 'GameServerTask', {
        family: `stacks-${tag}-app-${slug}-game`,
        cpu: settings.cpu,
        memoryLimitMiB: settings.memory,
        runtimePlatform: { cpuArchitecture: ecs.CpuArchitecture.ARM64, operatingSystemFamily: ecs.OperatingSystemFamily.LINUX },
      });
      taskDefinition.addContainer('GameServer', {
        containerName: GAME_CONTAINER_NAME,
        // The stock Node image (pinned); the start command fetches and runs the bundle.
        image: ecs.ContainerImage.fromRegistry(GAME_SERVER_IMAGE),
        command: gameBootstrapCommand(),
        user: 'node',
        logging: ecs.LogDrivers.awsLogs({ streamPrefix: 'room', logGroup: gameLogs }),
        // "Game over" goes out and results are written when ECS asks the task to stop.
        stopTimeout: cdk.Duration.seconds(30),
        environment: {
          TABLE_NAME: this.table.tableName,
          STACKS_APP: slug,
          STACKS_REALTIME_HTTP_HOST: this.eventApi.httpDns,
          STACKS_REALTIME_WS_HOST: this.eventApi.realtimeDns,
          STACKS_REALTIME_NAMESPACE: REALTIME_NAMESPACE,
          STACKS_GAME_KEY_ARN: gameKey.secretArn,
          STACKS_GAME_MAX_PLAYERS: String(settings.maxPlayers),
          STACKS_GAME_IDLE_MINUTES: String(settings.idleMinutes),
          STACKS_GAME_WARM_MINUTES: String(settings.warmMinutes),
          STACKS_GAME_MAX_HOURS: String(settings.maxHours),
          STACKS_GAME_PORT_MIN: String(GAME_PORT_MIN),
          STACKS_GAME_PORT_MAX: String(GAME_PORT_MAX),
        },
      });
      // The task role: the app's table, the game key, and the app's own Event API (it listens for
      // offers and publishes answers and room status with IAM).
      this.table.grantReadWriteData(taskDefinition.taskRole);
      gameKey.grantRead(taskDefinition.taskRole);
      const namespaceArn = `${this.eventApi.apiArn}/channelNamespace/${REALTIME_NAMESPACE}`;
      taskDefinition.taskRole.addToPrincipalPolicy(new iam.PolicyStatement({ actions: ['appsync:EventConnect'], resources: [this.eventApi.apiArn] }));
      taskDefinition.taskRole.addToPrincipalPolicy(new iam.PolicyStatement({ actions: ['appsync:EventSubscribe', 'appsync:EventPublish'], resources: [namespaceArn] }));
      // The execution role (pull the image, write logs) must exist before the Lambda can pass it.
      const executionRole = taskDefinition.obtainExecutionRole();

      // Inbound: the UDP port range from anywhere, and nothing else.
      const securityGroup = new ec2.CfnSecurityGroup(this, 'GameServerSecurityGroup', {
        groupDescription: `Stacks ${envName} ${slug} game servers: WebRTC data channels in, anything out`,
        vpcId,
        securityGroupIngress: [
          { ipProtocol: 'udp', fromPort: GAME_PORT_MIN, toPort: GAME_PORT_MAX, cidrIp: '0.0.0.0/0', description: 'WebRTC data channels' },
          { ipProtocol: 'udp', fromPort: GAME_PORT_MIN, toPort: GAME_PORT_MAX, cidrIpv6: '::/0', description: 'WebRTC data channels' },
        ],
        securityGroupEgress: [
          { ipProtocol: '-1', cidrIp: '0.0.0.0/0', description: 'Anything out' },
          { ipProtocol: '-1', cidrIpv6: '::/0', description: 'Anything out' },
        ],
      });

      // The API Lambda runs, stops and checks this app's tasks only: this task definition, this
      // cluster, and (to stop or describe) tasks tagged with this app.
      const taskArns = this.formatArn({ service: 'ecs', resource: 'task', resourceName: `${gameClusterName(envName)}/*` });
      const onCluster = { ArnEquals: { 'ecs:cluster': clusterArn } };
      this.handler.addToRolePolicy(
        new iam.PolicyStatement({
          actions: ['ecs:RunTask'],
          resources: [this.formatArn({ service: 'ecs', resource: 'task-definition', resourceName: `${taskDefinition.family}:*` })],
          conditions: onCluster,
        }),
      );
      this.handler.addToRolePolicy(
        new iam.PolicyStatement({
          actions: ['ecs:StopTask', 'ecs:DescribeTasks'],
          resources: [taskArns],
          conditions: { ...onCluster, StringEquals: { 'aws:ResourceTag/stacks:app': slug } },
        }),
      );
      this.handler.addToRolePolicy(
        new iam.PolicyStatement({
          actions: ['ecs:TagResource'],
          resources: [taskArns],
          conditions: { StringEquals: { 'ecs:CreateAction': 'RunTask', 'aws:RequestTag/stacks:app': slug } },
        }),
      );
      this.handler.addToRolePolicy(
        new iam.PolicyStatement({
          actions: ['iam:PassRole'],
          resources: [taskDefinition.taskRole.roleArn, executionRole.roleArn],
          conditions: { StringEquals: { 'iam:PassedToService': 'ecs-tasks.amazonaws.com' } },
        }),
      );
      // Describe calls can't be scoped to a resource.
      this.handler.addToRolePolicy(new iam.PolicyStatement({ actions: ['ec2:DescribeNetworkInterfaces'], resources: ['*'] }));
      gameKey.grantRead(this.handler);
      // The API signs the link the task fetches its game from: this one object, and only reads.
      // (Not `gameBundle.grantRead`: that grants the whole asset bucket, every app's code.)
      this.handler.addToRolePolicy(
        new iam.PolicyStatement({ actions: ['s3:GetObject'], resources: [`arn:${this.partition}:s3:::${gameBundle.s3BucketName}/${gameBundle.s3ObjectKey}`] }),
      );
      this.handler.addToRolePolicy(
        new iam.PolicyStatement({ actions: ['kms:Decrypt'], resources: ['*'], conditions: { StringEquals: { 'kms:ViaService': `s3.${this.region}.amazonaws.com` } } }),
      );
      // The platform's TURN key (two SecureStrings an admin stores once): these two and no other platform secret.
      const turnPrefix = platformSecretsPrefix(envName);
      this.handler.addToRolePolicy(
        new iam.PolicyStatement({
          actions: ['ssm:GetParameter'],
          resources: ['CLOUDFLARE_TURN_KEY_ID', 'CLOUDFLARE_TURN_API_TOKEN'].map((name) => this.formatArn({ service: 'ssm', resource: 'parameter', resourceName: `${turnPrefix.slice(1)}${name}` })),
        }),
      );
      this.handler.addToRolePolicy(
        new iam.PolicyStatement({ actions: ['kms:Decrypt'], resources: ['*'], conditions: { StringEquals: { 'kms:ViaService': `ssm.${this.region}.amazonaws.com` } } }),
      );
      this.handler.addEnvironment('STACKS_GAME_CLUSTER_ARN', clusterArn);
      this.handler.addEnvironment('STACKS_GAME_TASK_DEFINITION', taskDefinition.family);
      this.handler.addEnvironment('STACKS_GAME_CONTAINER', GAME_CONTAINER_NAME);
      this.handler.addEnvironment('STACKS_GAME_SUBNET_IDS', subnetIds);
      this.handler.addEnvironment('STACKS_GAME_SECURITY_GROUP', securityGroup.attrGroupId);
      this.handler.addEnvironment('STACKS_GAME_KEY_ARN', gameKey.secretArn);
      this.handler.addEnvironment('STACKS_GAME_BUNDLE_BUCKET', gameBundle.s3BucketName);
      this.handler.addEnvironment('STACKS_GAME_BUNDLE_KEY', gameBundle.s3ObjectKey);
      this.handler.addEnvironment('STACKS_GAME_TURN_PREFIX', turnPrefix);
      // RunTask names the family, so it must wait for the first revision to exist.
      this.handler.node.addDependency(taskDefinition);

      // The cost guard's last line: every server logs a heartbeat with its uptime once a minute; a
      // metric filter counts the ones past 3 hours, and one of those is an alarm. (Rooms end by
      // themselves at `maxHours`, and the API stops stragglers; this catches both failing.)
      const longRunning = new logs.MetricFilter(this, 'GameServerLongRunning', {
        logGroup: gameLogs,
        filterPattern: logs.FilterPattern.numberValue('$.uptimeSeconds', '>=', GAME_ALARM_AFTER_HOURS * 3600),
        metricNamespace: `Stacks/${tag}/GameServer`,
        metricName: `${slug}-long-running`,
        metricValue: '1',
      });
      const alarm = new cloudwatch.Alarm(this, 'GameServerLongRunningAlarm', {
        alarmName: `stacks-${tag}-${slug}-game-server-long-running`,
        alarmDescription: `A ${slug} game server (${envName}) has been running for over ${GAME_ALARM_AFTER_HOURS} hours. Stop it in the ECS console (cluster ${gameClusterName(envName)}).`,
        metric: longRunning.metric({ statistic: 'Sum', period: cdk.Duration.minutes(5) }),
        threshold: 1,
        evaluationPeriods: 1,
        comparisonOperator: cloudwatch.ComparisonOperator.GREATER_THAN_OR_EQUAL_TO_THRESHOLD,
        treatMissingData: cloudwatch.TreatMissingData.NOT_BREACHING,
      });
      alarm.addAlarmAction({ bind: () => ({ alarmActionArn: alarmTopicArn }) });

      new cdk.CfnOutput(this, 'GameServerTaskFamily', { value: taskDefinition.family });
      new cdk.CfnOutput(this, 'GameServerLogGroup', { value: gameLogs.logGroupName });
    }

    // 4. HTTP API, reached same-origin through CloudFront (no CORS). Throttled: some routes are public.
    const httpApi = new apigw.HttpApi(this, 'HttpApi');
    const stage = httpApi.defaultStage!.node.defaultChild as apigw.CfnStage;
    stage.defaultRouteSettings = { throttlingRateLimit: API_RATE_LIMIT, throttlingBurstLimit: API_BURST_LIMIT };
    const integration = new integrations.HttpLambdaIntegration('LambdaIntegration', this.handler);
    httpApi.addRoutes({ path: '/api/{proxy+}', methods: [apigw.HttpMethod.ANY], integration });
    // Sign-in and browser error reports (public routes) get their own, lower caps (#102).
    addRouteThrottles(httpApi, stage, integration, APP_ROUTE_THROTTLES);
    const apiDomain = cdk.Fn.select(2, cdk.Fn.split('/', httpApi.apiEndpoint));

    // 5. Domain: <slug>.<rootDomain> with the platform's wildcard certificate (read from SSM at deploy time).
    const domainName = `${slug}.${env.rootDomain}`;
    const useDomain = !!env.hostedZoneId;
    const certificate = useDomain
      ? acm.Certificate.fromCertificateArn(this, 'Certificate', ssm.StringParameter.valueForStringParameter(this, ssmNames(envName).certificateArn))
      : undefined;

    // The app's Content-Security-Policy, in a <meta> in every page (#203). The security headers and a
    // baseline CSP header (frame-ancestors, which a meta can't carry) come from the platform's shared
    // AppHeaders policy, read from SSM at deploy time: CloudFront allows 20 response headers policies
    // per account by default, so apps no longer get one each (docs/specs/203-cloudfront-quotas.md).
    // The shared header's script-src is the platform's own, so a manifest's script sources would be blocked.
    if (manifest.csp?.scriptSrc !== undefined) throw new Error(`${slug}: csp.scriptSrc can't be used: the shared headers policy allows scripts only from the app and the portal (#203)`);
    const csp = buildCsp(manifest, { authOrigin: auth, ...(realtimeHost ? { connectSrc: [`wss://${realtimeHost}`] } : {}) });
    const spaRewrite = new cloudfront.Function(this, 'SpaRewrite', {
      runtime: cloudfront.FunctionRuntime.JS_2_0,
      code: cloudfront.FunctionCode.fromInline(siteRouterCode(props.env)),
    });
    this.distribution = new cloudfront.Distribution(this, 'Distribution', {
      comment: `stacks ${envTag(envName)} ${slug}`,
      defaultBehavior: {
        origin: origins.S3BucketOrigin.withOriginAccessControl(webBucket),
        viewerProtocolPolicy: cloudfront.ViewerProtocolPolicy.REDIRECT_TO_HTTPS,
        responseHeadersPolicy: cloudfront.ResponseHeadersPolicy.fromResponseHeadersPolicyId(
          this,
          'SharedHeaders',
          ssm.StringParameter.valueForStringParameter(this, ssmNames(envName).appHeadersPolicyId),
        ),
        functionAssociations: [{ function: spaRewrite, eventType: cloudfront.FunctionEventType.VIEWER_REQUEST }],
      },
      additionalBehaviors: {
        '/api/*': {
          origin: new origins.HttpOrigin(apiDomain, { protocolPolicy: cloudfront.OriginProtocolPolicy.HTTPS_ONLY }),
          viewerProtocolPolicy: cloudfront.ViewerProtocolPolicy.REDIRECT_TO_HTTPS,
          allowedMethods: cloudfront.AllowedMethods.ALLOW_ALL,
          cachePolicy: cloudfront.CachePolicy.CACHING_DISABLED,
          // Forwards cookies (the session) and the query string; not Host, which API Gateway needs as its own.
          originRequestPolicy: cloudfront.OriginRequestPolicy.ALL_VIEWER_EXCEPT_HOST_HEADER,
        },
      },
      defaultRootObject: 'index.html',
      ...(useDomain && certificate ? { domainNames: [domainName], certificate } : {}),
    });

    if (useDomain) {
      const zone = route53.HostedZone.fromHostedZoneAttributes(this, 'Zone', {
        hostedZoneId: env.hostedZoneId,
        zoneName: env.hostedZoneName ?? env.rootDomain,
      });
      const target = route53.RecordTarget.fromAlias(new targets.CloudFrontTarget(this.distribution));
      new route53.ARecord(this, 'AliasRecord', { zone, recordName: domainName, target });
      new route53.AaaaRecord(this, 'AliasRecordIpv6', { zone, recordName: domainName, target });
    }

    // 6. The SPA. Hashed assets/ are immutable and never pruned (open tabs keep working across
    //    deploys); everything else is no-cache and goes up after them. config.json and each page's
    //    CSP meta are written here so one build serves every environment (deploy-time values, such
    //    as the realtime host, are filled in by the deployment).
    const webDist = props.webDistPath ?? path.join(props.appDir, 'web/dist');
    const pageCsp = metaCsp(csp);
    // Pages get the app's CSP as a meta; anything else has only the shared baseline header. So a page
    // must be a top-level-or-nested `.html` outside assets/ (#203).
    const unmetaed = scriptlessPagesCheck(webDist);
    if (unmetaed.length) throw new Error(`${slug}: these would be served without the app's CSP (#203): ${unmetaed.join('; ')}`);
    if (!existsSync(path.join(webDist, 'index.html'))) throw new Error(`${slug}: no index.html in ${webDist} (build the web app first)`);
    const pages = htmlPages(webDist);
    // Each page is excluded from the asset by name, read as a glob: a glob character would leave the
    // page without its meta in the asset, uploaded over the one that has it.
    const globby = pages.filter((p) => /[[\]*?{}!\\()+@]|(^|\/)#/.test(p));
    if (globby.length) throw new Error(`${slug}: rename ${globby.join(', ')}: page names can't have [ ] * ? { } ! \\ ( ) + @ or start with # (#203)`);
    const assets = new s3deploy.BucketDeployment(this, 'DeployWebAssets', {
      sources: [s3deploy.Source.asset(path.join(webDist, 'assets'))],
      destinationBucket: webBucket,
      destinationKeyPrefix: 'assets/',
      prune: false,
      cacheControl: [s3deploy.CacheControl.setPublic(), s3deploy.CacheControl.maxAge(cdk.Duration.days(365)), s3deploy.CacheControl.immutable()],
      memoryLimit: 512,
    });
    const site = new s3deploy.BucketDeployment(this, 'DeployWeb', {
      sources: [
        s3deploy.Source.asset(webDist, { exclude: ['assets', 'assets/**', ...pages] }),
        ...pages.map((page) => s3deploy.Source.data(page, injectCspMeta(readFileSync(path.join(webDist, page), 'utf8'), pageCsp, `${slug}/web/dist/${page}`))),
        s3deploy.Source.jsonData('config.json', {
          app: slug,
          name: manifest.name,
          env: envName,
          authOrigin: auth,
          ...(realtimeHost ? { realtime: realtimeConfig } : {}),
        }),
      ],
      destinationBucket: webBucket,
      exclude: ['assets/*'],
      cacheControl: [s3deploy.CacheControl.noCache()],
      distribution: this.distribution,
      distributionPaths: ['/*'],
      memoryLimit: 512,
    });
    site.node.addDependency(assets);

    // 7. Register with the platform: it reads these to list the app, check its credential and end sessions.
    const manifestJson = JSON.stringify(manifest);
    if (manifestJson.length > 4000) throw new Error(`${slug}: app.manifest.json is ${manifestJson.length} characters; the registry allows 4000`);
    new ssm.StringParameter(this, 'RegistryManifest', { parameterName: `/stacks/${envTag(envName)}/apps/${slug}/manifest`, stringValue: manifestJson });
    new ssm.StringParameter(this, 'RegistryTable', { parameterName: `/stacks/${envTag(envName)}/apps/${slug}/table`, stringValue: this.table.tableName });

    this.siteUrl = useDomain ? origin : `https://${this.distribution.distributionDomainName}`;
    new cdk.CfnOutput(this, 'SiteURL', { value: this.siteUrl });
    // What the smoke check expects each page to send (#203): the policy in its <meta>, and the CSP header.
    new cdk.CfnOutput(this, 'CspMeta', { value: pageCsp });
    new cdk.CfnOutput(this, 'CspHeader', { value: appBaselineCsp(auth) });
    new cdk.CfnOutput(this, 'TableName', { value: this.table.tableName });
    new cdk.CfnOutput(this, 'CredentialSecretArn', { value: credential.secretArn });
  }
}
