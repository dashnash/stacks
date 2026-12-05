import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import * as cdk from 'aws-cdk-lib';
import { Match, Template } from 'aws-cdk-lib/assertions';
import { beforeAll, describe, expect, it } from 'vitest';
import type { AppManifest } from '@stacks/manifest';
import { API_BURST_LIMIT, API_RATE_LIMIT, appBaselineCsp, AppStack, CiStack, BACKUP_PLAN_NAME, PLATFORM_ROUTE_THROTTLES, BACKUP_RETENTION_DAYS, BACKUP_VAULT_NAME, CONTENT_NONCURRENT_DAYS, PlatformStack, PORTAL_CSP, portalRouterCode, type EnvConfig } from '../src/index';

const env: EnvConfig = { rootDomain: 'test.example.com', hostedZoneId: 'Z123', hostedZoneName: 'example.com', googleClientId: 'gid', platformAdmins: ['root@x.dev', 'two@x.dev'] };
const repoRoot = path.resolve(__dirname, '../../..');
let webDist: string;

beforeAll(() => {
  webDist = fs.mkdtempSync(path.join(os.tmpdir(), 'stacks-portal-'));
  fs.writeFileSync(path.join(webDist, 'index.html'), '<!doctype html><html><head><meta charset="UTF-8" /><title>t</title></head></html>');
  fs.mkdirSync(path.join(webDist, 'assets'));
  fs.writeFileSync(path.join(webDist, 'assets', 'a.js'), '1');
});

function synth(e = env) {
  const app = new cdk.App({ context: { 'aws:cdk:bundling-stacks': [] } });
  const stack = new PlatformStack(app, { envName: 'staging', env: e, region: 'us-east-1', repoRoot, webDistPath: webDist, apiEntry: path.join(__dirname, 'fake-entry.ts') });
  return Template.fromStack(stack);
}

describe('PlatformStack', () => {
  it('has one shared security headers policy for every app, shared through SSM (#203)', () => {
    const t = synth();
    // The portal's own and the apps' shared one: two per environment, whatever the number of apps.
    t.resourceCountIs('AWS::CloudFront::ResponseHeadersPolicy', 2);
    const policies = t.findResources('AWS::CloudFront::ResponseHeadersPolicy');
    const [id, shared] = Object.entries(policies).find(([, p]) => p.Properties.ResponseHeadersPolicyConfig.Comment.startsWith('Security headers for every Stacks app'))!;
    expect(id).toMatch(/^AppHeaders/);
    expect(shared.Properties.ResponseHeadersPolicyConfig.SecurityHeadersConfig).toEqual({
      ContentSecurityPolicy: { ContentSecurityPolicy: appBaselineCsp('https://auth.test.example.com'), Override: true },
      StrictTransportSecurity: { AccessControlMaxAgeSec: 31536000, IncludeSubdomains: false, Override: true },
      ContentTypeOptions: { Override: true },
      FrameOptions: { FrameOption: 'DENY', Override: true },
      ReferrerPolicy: { ReferrerPolicy: 'strict-origin-when-cross-origin', Override: true },
    });
    // Same values as the portal's, apart from the CSP.
    const portal = Object.values(policies).find((p) => p !== shared)!.Properties.ResponseHeadersPolicyConfig.SecurityHeadersConfig;
    expect({ ...portal, ContentSecurityPolicy: undefined }).toEqual({ ...shared.Properties.ResponseHeadersPolicyConfig.SecurityHeadersConfig, ContentSecurityPolicy: undefined });
    t.hasResourceProperties('AWS::SSM::Parameter', { Name: '/stacks/test/cloudfront/app-headers-policy-id', Value: { Ref: id } });
    t.hasOutput('PortalCsp', { Value: PORTAL_CSP });
  });

  it('creates the wildcard certificate and shares its ARN through SSM', () => {
    const t = synth();
    t.hasResourceProperties('AWS::CertificateManager::Certificate', { DomainName: '*.test.example.com', SubjectAlternativeNames: ['test.example.com'] });
    t.hasResourceProperties('AWS::SSM::Parameter', { Name: '/stacks/test/certificate-arn' });
    // Replacing it (a new rootDomain) must not try to delete the old one while app distributions use it.
    t.hasResource('AWS::CertificateManager::Certificate', { DeletionPolicy: 'Retain', UpdateReplacePolicy: 'Retain' });
  });

  it('has the game network: a VPC with two public subnets and no NAT, an ECS cluster, the alarm topic, all shared through SSM', () => {
    const t = synth();
    t.resourceCountIs('AWS::EC2::VPC', 1);
    t.resourceCountIs('AWS::EC2::Subnet', 2);
    for (const az of ['us-east-1a', 'us-east-1b']) t.hasResourceProperties('AWS::EC2::Subnet', { AvailabilityZone: az, MapPublicIpOnLaunch: true });
    t.resourceCountIs('AWS::EC2::InternetGateway', 1);
    t.resourceCountIs('AWS::EC2::NatGateway', 0);
    t.resourceCountIs('AWS::EC2::EIP', 0);
    // Every subnet routes straight to the internet gateway.
    t.resourceCountIs('AWS::EC2::Route', 2);
    t.hasResourceProperties('AWS::EC2::Route', { DestinationCidrBlock: '0.0.0.0/0', GatewayId: Match.anyValue() });
    t.hasResourceProperties('AWS::ECS::Cluster', { ClusterName: 'stacks-test-games', ClusterSettings: [{ Name: 'containerInsights', Value: 'disabled' }] });
    t.hasResourceProperties('AWS::SNS::Topic', { TopicName: 'stacks-test-game-alarms' });
    for (const name of ['vpc-id', 'subnet-ids', 'cluster-arn', 'alarm-topic-arn']) t.hasResourceProperties('AWS::SSM::Parameter', { Name: `/stacks/test/game/${name}`, Type: 'String' });
    // Nothing here needs a Lambda or a role of its own (no custom resources).
    expect(Object.keys(t.findResources('Custom::VpcRestrictDefaultSG'))).toEqual([]);
    // Every role in the stack still carries the staging boundary.
    for (const [id, r] of Object.entries(t.findResources('AWS::IAM::Role'))) expect(JSON.stringify(r.Properties.PermissionsBoundary), id).toContain('stacks-test-boundary');
  });

  it('serves the portal at auth.<domain> and the bare domain, with sign-in routes going to the API', () => {
    const t = synth();
    t.hasResourceProperties('AWS::CloudFront::Distribution', {
      DistributionConfig: Match.objectLike({
        Aliases: ['auth.test.example.com', 'test.example.com'],
        CacheBehaviors: Match.arrayWith([Match.objectLike({ PathPattern: '/api/*' }), Match.objectLike({ PathPattern: '/authorize' }), Match.objectLike({ PathPattern: '/logout' })]),
      }),
    });
    for (const key of ['GET /authorize', 'GET /logout', 'ANY /api/{proxy+}']) t.hasResourceProperties('AWS::ApiGatewayV2::Route', { RouteKey: key });
    t.hasResourceProperties('AWS::Route53::RecordSet', { Name: 'auth.test.example.com.', Type: 'A' });
    t.hasResourceProperties('AWS::CloudFront::ResponseHeadersPolicy', {
      ResponseHeadersPolicyConfig: Match.objectLike({ SecurityHeadersConfig: Match.objectLike({ ContentSecurityPolicy: { ContentSecurityPolicy: PORTAL_CSP, Override: true } }) }),
    });
    expect(portalRouterCode('test.example.com')).toContain("'https://auth.test.example.com' + request.uri");
  });

  it('puts the API into maintenance only when the environment says so', () => {
    const vars = (t: Template) => JSON.stringify(Object.values(t.findResources('AWS::Lambda::Function')).map((f) => f.Properties?.Environment?.Variables ?? {}));
    expect(vars(synth())).not.toContain('STACKS_MAINTENANCE');
    expect(vars(synth({ ...env, maintenance: true }))).toContain('"STACKS_MAINTENANCE":"1"');
  });

  it('configures the Lambda and limits it to the registry, app credentials and app session items', () => {
    const t = synth();
    t.hasResourceProperties('AWS::Lambda::Function', {
      Environment: { Variables: Match.objectLike({ STACKS_ENV_TAG: 'test', STACKS_ROOT_DOMAIN: 'test.example.com', GOOGLE_CLIENT_ID: 'gid', PLATFORM_ADMINS: 'root@x.dev,two@x.dev' }) },
    });
    const policies = JSON.stringify(t.findResources('AWS::IAM::Policy'));
    expect(policies).toContain('parameter/stacks/test/apps/*');
    expect(policies).toContain('secret:stacks-test-app-*');
    expect(policies).toContain('table/stacks-test-app-*');
    expect(policies).toContain('"dynamodb:LeadingKeys":["SESSION#*","USERSESSIONS#*"]');
  });

  it('tells the Lambda the web Services ID for Sign in with Apple, and lets the portal load Apple JS', () => {
    const t = synth({ ...env, appleServicesId: 'ninja.dashnash.stacks.test.web' });
    t.hasResourceProperties('AWS::Lambda::Function', { Environment: { Variables: Match.objectLike({ APPLE_SERVICES_ID: 'ninja.dashnash.stacks.test.web' }) } });
    expect(PORTAL_CSP).toContain('https://appleid.cdn-apple.com');
    expect(PORTAL_CSP).toMatch(/frame-src[^;]*https:\/\/appleid\.apple\.com/);
  });

  it('lets the Lambda read the APNs key from its own secrets path, decrypting only through SSM', () => {
    const t = synth({ ...env, native: { appleTeamId: '47ZUZ59AHR', iosBundleId: 'ninja.dashnash.stacks.test', googleIosClientIds: [], minShellVersion: '1.0.0' } });
    t.hasResourceProperties('AWS::Lambda::Function', {
      Environment: { Variables: Match.objectLike({ PLATFORM_SECRETS_PREFIX: '/stacks/test/secrets/platform/', IOS_BUNDLE_ID: 'ninja.dashnash.stacks.test', APPLE_TEAM_ID: '47ZUZ59AHR' }) },
    });
    const policies = JSON.stringify(t.findResources('AWS::IAM::Policy'));
    expect(policies).toContain(':parameter/stacks/test/secrets/platform/*');
    expect(policies).toContain('ssm.us-east-1.amazonaws.com');
    expect(JSON.stringify(t.findResources('AWS::SSM::Parameter'))).not.toContain('/secrets/');
  });

  it('lets the Lambda read metrics and query only this environment\'s log groups, for the Monitoring page (#81)', () => {
    const statements = Object.values(synth().findResources('AWS::IAM::Policy')).flatMap((p) => p.Properties.PolicyDocument.Statement as { Sid?: string; Action: string | string[]; Resource: unknown }[]);
    const bySid = (sid: string) => statements.find((s) => s.Sid === sid)!;
    expect(bySid('MonitoringMetrics')).toMatchObject({ Action: 'cloudwatch:GetMetricData', Resource: '*' });
    expect(bySid('MonitoringQueryResults')).toMatchObject({ Action: ['logs:GetQueryResults', 'logs:StopQuery', 'logs:DescribeLogGroups'], Resource: '*' });
    const start = bySid('MonitoringStartQuery');
    expect(start.Action).toBe('logs:StartQuery');
    expect(JSON.stringify(start.Resource)).toContain(':log-group:/stacks/test/*');
    // Nothing else may start a query, on any resource.
    expect(statements.filter((s) => [s.Action].flat().some((a) => a === 'logs:StartQuery' || a === 'logs:*'))).toEqual([start]);
    // Staging roles carry the boundary, so it must allow the metrics call too.
    const ci = Template.fromStack(new CiStack(new cdk.App(), 'stacks-ci', { githubRepo: 'dashnash/stacks', region: 'us-east-1' }));
    const boundary = Object.values(ci.findResources('AWS::IAM::ManagedPolicy')).find((p) => p.Properties.ManagedPolicyName === 'stacks-test-boundary')!;
    const runtime = (boundary.Properties.PolicyDocument.Statement as { Sid: string; Action: string[] }[]).find((s) => s.Sid === 'AppRuntime')!;
    expect(runtime.Action).toEqual(expect.arrayContaining(['cloudwatch:GetMetricData', 'logs:*']));
  });

  it('works without a hosted zone (CloudFront domain, no certificate)', () => {
    const t = synth({ ...env, hostedZoneId: '' });
    t.resourceCountIs('AWS::CertificateManager::Certificate', 0);
    t.resourceCountIs('AWS::Route53::RecordSet', 0);
  });
});

describe('AppStack contentPacks', () => {
  it('adds a private content bucket, lets the Lambda read, write and delete there, and never prunes uploads', () => {
    const contentDir = fs.mkdtempSync(path.join(os.tmpdir(), 'stacks-content-'));
    fs.writeFileSync(path.join(contentDir, 'quotes.json'), '[]');
    const manifest: AppManifest = {
      slug: 'club', name: 'Club', tagline: 't', description: 'd', visibility: 'private', modules: ['contentPacks'],
      roles: [{ id: 'OWNER', label: 'Owner', canManageAccess: true }, { id: 'MEMBER', label: 'Member' }],
      topRole: 'OWNER', defaultRole: 'MEMBER', owners: ['o@x.dev'],
    };
    const app = new cdk.App({ context: { 'aws:cdk:bundling-stacks': [] } });
    const t = Template.fromStack(
      new AppStack(app, { manifest, envName: 'production', env, region: 'us-east-1', repoRoot, appDir: '/nowhere', webDistPath: webDist, contentDir, apiEntry: path.join(__dirname, 'fake-entry.ts') }),
    );
    t.hasResourceProperties('AWS::Lambda::Function', { Environment: { Variables: Match.objectLike({ CONTENT_BUCKET: Match.anyValue() }) } });
    t.hasResourceProperties('Custom::CDKBucketDeployment', { Prune: false });
    const actions = Object.values(t.findResources('AWS::IAM::Policy'))
      .flatMap((p) => (p as { Properties: { PolicyDocument: { Statement: { Action: string | string[] }[] } } }).Properties.PolicyDocument.Statement)
      .flatMap((st) => [st.Action].flat());
    expect(actions).toEqual(expect.arrayContaining(['s3:GetObject*', 's3:PutObject', 's3:DeleteObject*']));
    t.hasResource('AWS::S3::Bucket', { DeletionPolicy: 'Retain', Properties: Match.objectLike({ PublicAccessBlockConfiguration: Match.objectLike({ BlockPublicAcls: true }) }) });
    // #97: the only copy of members' photos keeps old versions for 90 days.
    t.hasResourceProperties('AWS::S3::Bucket', {
      VersioningConfiguration: { Status: 'Enabled' },
      LifecycleConfiguration: {
        Rules: [Match.objectLike({ Id: 'ExpireOldVersions', Status: 'Enabled', NoncurrentVersionExpiration: { NoncurrentDays: CONTENT_NONCURRENT_DAYS }, ExpiredObjectDeleteMarker: true, AbortIncompleteMultipartUpload: { DaysAfterInitiation: 7 } })],
      },
    });
    // Only the content bucket is versioned (the web bucket is rebuilt on every deploy).
    expect(Object.values(t.findResources('AWS::S3::Bucket', { Properties: { VersioningConfiguration: { Status: 'Enabled' } } }))).toHaveLength(1);
  });
});

describe('Backups and point-in-time recovery (#97)', () => {
  const manifest: AppManifest = {
    slug: 'hello', name: 'Hello', tagline: 't', description: 'd', visibility: 'public',
    roles: [{ id: 'OWNER', label: 'Owner', canManageAccess: true }, { id: 'MEMBER', label: 'Member' }],
    topRole: 'OWNER', defaultRole: 'MEMBER', owners: ['o@x.dev'],
  };
  const platform = (envName: 'staging' | 'production') =>
    Template.fromStack(new PlatformStack(new cdk.App({ context: { 'aws:cdk:bundling-stacks': [] } }), { envName, env, region: 'us-east-1', repoRoot, webDistPath: webDist, apiEntry: path.join(__dirname, 'fake-entry.ts') }));
  const appStack = (envName: 'staging' | 'production') =>
    Template.fromStack(new AppStack(new cdk.App({ context: { 'aws:cdk:bundling-stacks': [] } }), { manifest, envName, env, region: 'us-east-1', repoRoot, appDir: '/nowhere', webDistPath: webDist, apiEntry: path.join(__dirname, 'fake-entry.ts') }));

  it('turns on PITR for platform and app tables in both environments', () => {
    for (const envName of ['staging', 'production'] as const) {
      for (const t of [platform(envName), appStack(envName)]) {
        t.hasResourceProperties('AWS::DynamoDB::Table', { PointInTimeRecoverySpecification: { PointInTimeRecoveryEnabled: true } });
      }
    }
  });

  it('backs up every production table monthly, kept a year, in a retained vault', () => {
    const t = platform('production');
    t.hasResource('AWS::Backup::BackupVault', { DeletionPolicy: 'Retain', Properties: { BackupVaultName: BACKUP_VAULT_NAME } });
    t.hasResourceProperties('AWS::Backup::BackupPlan', {
      BackupPlan: {
        BackupPlanName: BACKUP_PLAN_NAME,
        BackupPlanRule: [Match.objectLike({ RuleName: 'Monthly', ScheduleExpression: 'cron(0 5 1 * ? *)', Lifecycle: { DeleteAfterDays: BACKUP_RETENTION_DAYS } })],
      },
    });
    t.hasResourceProperties('AWS::Backup::BackupSelection', {
      BackupSelection: {
        SelectionName: 'production-tables',
        Resources: [Match.objectLike({ 'Fn::Join': Match.arrayWith([Match.arrayWith([':table/*'])]) })],
        Conditions: { StringEquals: [{ ConditionKey: 'aws:ResourceTag/stacks:env', ConditionValue: 'production' }] },
      },
    });
    expect(JSON.stringify(t.findResources('AWS::Backup::BackupSelection'))).not.toContain('ListOfTags');
  });

  it('has no backup plan on staging', () => {
    const t = platform('staging');
    t.resourceCountIs('AWS::Backup::BackupPlan', 0);
    t.resourceCountIs('AWS::Backup::BackupVault', 0);
  });
});

describe('AppStack registry entries', () => {
  it('registers the manifest and table name with the platform', () => {
    const manifest: AppManifest = {
      slug: 'hello', name: 'Hello', tagline: 't', description: 'd', visibility: 'public',
      roles: [{ id: 'OWNER', label: 'Owner', canManageAccess: true }, { id: 'MEMBER', label: 'Member' }],
      topRole: 'OWNER', defaultRole: 'MEMBER', owners: ['o@x.dev'],
    };
    const app = new cdk.App({ context: { 'aws:cdk:bundling-stacks': [] } });
    const t = Template.fromStack(
      new AppStack(app, { manifest, envName: 'staging', env, region: 'us-east-1', repoRoot, appDir: '/nowhere', webDistPath: webDist, apiEntry: path.join(__dirname, 'fake-entry.ts') }),
    );
    t.hasResourceProperties('AWS::SSM::Parameter', { Name: '/stacks/test/apps/hello/manifest', Value: JSON.stringify(manifest) });
    t.hasResourceProperties('AWS::SSM::Parameter', { Name: '/stacks/test/apps/hello/table' });
  });
});

describe('AppStack secrets', () => {
  const withSecrets = (secrets?: AppManifest['secrets']) => {
    const manifest: AppManifest = {
      slug: 'club', name: 'Club', tagline: 't', description: 'd', visibility: 'private',
      roles: [{ id: 'OWNER', label: 'Owner', canManageAccess: true }, { id: 'MEMBER', label: 'Member' }],
      topRole: 'OWNER', defaultRole: 'MEMBER', owners: ['o@x.dev'], ...(secrets ? { secrets } : {}),
    };
    const app = new cdk.App({ context: { 'aws:cdk:bundling-stacks': [] } });
    return Template.fromStack(
      new AppStack(app, { manifest, envName: 'staging', env, region: 'us-east-1', repoRoot, appDir: '/nowhere', webDistPath: webDist, apiEntry: path.join(__dirname, 'fake-entry.ts') }),
    );
  };

  it('lets the Lambda read only its own secrets, outside the registry path, and decrypt only through SSM', () => {
    const t = withSecrets([{ name: 'GOOGLE_BOOKS_API_KEY', optional: true }]);
    t.hasResourceProperties('AWS::Lambda::Function', { Environment: { Variables: Match.objectLike({ STACKS_SECRETS_PREFIX: '/stacks/test/secrets/club/' }) } });
    const policies = JSON.stringify(t.findResources('AWS::IAM::Policy'));
    expect(policies).toContain(':parameter/stacks/test/secrets/club/*');
    expect(policies).toContain('ssm.us-east-1.amazonaws.com');
    // No parameter is created: the value is put in by hand, never through CloudFormation.
    expect(JSON.stringify(t.findResources('AWS::SSM::Parameter'))).not.toContain('/secrets/');
  });

  it('adds nothing when the manifest declares no secrets', () => {
    const t = withSecrets();
    expect(JSON.stringify(t.toJSON())).not.toContain('STACKS_SECRETS_PREFIX');
    expect(JSON.stringify(t.findResources('AWS::IAM::Policy'))).not.toContain('kms:ViaService');
  });

  it('caps sign-in, access requests and error reports per route, each on its own route to the same Lambda (#102)', () => {
    const t = synth();
    const json = t.toJSON() as { Resources: Record<string, { Type: string; Properties: Record<string, unknown>; DependsOn?: string[] }> };
    const resources = Object.entries(json.Resources);
    const routes = resources.filter(([, r]) => r.Type === 'AWS::ApiGatewayV2::Route');
    const target = (key: string) => routes.find(([, r]) => r.Properties.RouteKey === key)?.[1].Properties.Target;
    const proxyTarget = target('ANY /api/{proxy+}');
    expect(proxyTarget).toBeDefined();
    for (const { routeKey } of PLATFORM_ROUTE_THROTTLES) expect(target(routeKey), routeKey).toEqual(proxyTarget);
    const [, stage] = resources.find(([, r]) => r.Type === 'AWS::ApiGatewayV2::Stage')!;
    expect(stage.Properties.DefaultRouteSettings).toEqual({ ThrottlingRateLimit: API_RATE_LIMIT * 2, ThrottlingBurstLimit: API_BURST_LIMIT * 2 });
    expect(stage.Properties.RouteSettings).toEqual(
      Object.fromEntries(PLATFORM_ROUTE_THROTTLES.map((r) => [r.routeKey, { ThrottlingRateLimit: r.rate, ThrottlingBurstLimit: r.burst }])),
    );
    for (const r of PLATFORM_ROUTE_THROTTLES) {
      expect(r.rate, r.routeKey).toBeLessThan(API_RATE_LIMIT * 2);
      expect(r.burst, r.routeKey).toBeLessThan(API_BURST_LIMIT * 2);
    }
    // CloudFormation rejects settings for a route that doesn't exist yet.
    for (const { routeKey } of PLATFORM_ROUTE_THROTTLES) {
      const [id] = routes.find(([, r]) => r.Properties.RouteKey === routeKey)!;
      expect(stage.DependsOn ?? [], routeKey).toContain(id);
    }
  });
});
