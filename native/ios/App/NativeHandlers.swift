import GoogleSignIn
import StacksShellCore
import UIKit

/// What the app does for a page (protocol 1: native/protocol/v1.json). The router has already
/// checked who is asking: `auth.*` only reaches here from the portal's own page.
@MainActor
enum NativeHandlers {
    static func register(on router: BridgeRouter, shell: Shell) {
        let settings = shell.settings

        router.register("app.info") { @MainActor _ in
            .object([
                "version": .string(settings.appVersion),
                "build": .string(settings.build),
                "commit": .string(settings.commit),
                "platform": .string("ios"),
                "protocol": .number(Double(BridgeProtocol.version)),
            ])
        }

        // Google's sign-in sheet (it shares Safari's Google session: usually one tap). The token is
        // addressed to the platform's web client, which is what the portal's POST /auth/google checks.
        router.register("auth.google") { @MainActor [weak shell] _ in
            guard !settings.googleClientID.isEmpty else {
                throw BridgeError(.unsupported, "Google sign-in isn't set up in this build yet")
            }
            guard let presenter = shell?.presenter else { throw BridgeError(.failed, "Nothing to show the sign-in on") }
            GIDSignIn.sharedInstance.configuration = GIDConfiguration(clientID: settings.googleClientID, serverClientID: settings.googleServerClientID)
            do {
                let result = try await GIDSignIn.sharedInstance.signIn(withPresenting: presenter)
                guard let token = result.user.idToken?.tokenString else { throw BridgeError(.failed, "Google didn't return a sign-in token") }
                return .object(["credential": .string(token)])
            } catch let error as GIDSignInError where error.code == .canceled {
                throw BridgeError(.cancelled, "Sign-in was cancelled")
            }
        }

        // Signing out ends every session and the platform forgets this person's devices: forget
        // the Google session, this device's key and the badge here too.
        // The system's Sign in with Apple sheet (Face ID, usually one tap). The token is addressed to
        // this app's bundle ID, which the portal's POST /auth/apple accepts.
        router.register("auth.apple") { @MainActor [weak shell] _ in
            guard let shell else { throw BridgeError(.failed, "The app is closing") }
            return try await AppleSignIn.run(anchor: shell.webView.window)
        }

        router.register("auth.signedOut") { @MainActor [weak shell] _ in
            GIDSignIn.sharedInstance.signOut()
            DeviceKeychain.clear()
            await shell?.push.setBadge(0)
            return .object([:])
        }

        router.register("push.status") { @MainActor [weak shell] _ in
            guard let shell else { throw BridgeError(.failed, "The app is closing") }
            return .object([
                "permission": .string(await shell.push.permission()),
                "deviceId": DeviceKeychain.deviceId.map { JSONValue.string($0) } ?? JSONValue.null,
            ])
        }

        // The page registers the token with its own session (POST /devices), then hands back the
        // platform's device id and secret for the Keychain.
        router.register("push.register") { @MainActor [weak shell] _ in
            guard let shell else { throw BridgeError(.failed, "The app is closing") }
            return try await shell.push.register()
        }

        router.register("push.saveDevice") { @MainActor args in
            guard let id = args["id"]?.stringValue, !id.isEmpty, let secret = args["secret"]?.stringValue, !secret.isEmpty else {
                throw BridgeError(.failed, "\"id\" and \"secret\" are required")
            }
            try DeviceKeychain.save(id: id, secret: secret)
            return .object([:])
        }

        router.register("badge.set") { @MainActor [weak shell] args in
            guard case .number(let count)? = args["count"] else { throw BridgeError(.failed, "\"count\" is required") }
            await shell?.push.setBadge(Push.badgeCount(count))
            return .object([:])
        }

        // The Game kit (apps that declared "motion", "camera", "body", "bluetooth", "haptics" or "screen"; checked by the router).
        router.register("motion.start") { @MainActor [weak shell] args in
            guard let shell else { throw BridgeError(.failed, "The app is closing") }
            return try shell.gameKit.startMotion(try GameKit.motionStart(args))
        }
        router.register("motion.stop") { @MainActor [weak shell] args in
            shell?.gameKit.stopMotion(channel: try GameKit.channel(args))
            return .object([:])
        }
        router.register("camera.locate") { @MainActor [weak shell] args in
            guard let shell else { throw BridgeError(.failed, "The app is closing") }
            return try await shell.gameKit.locate(try CameraKit.locate(args))
        }
        // Body tracking (#179): the page gets coordinates only (BodyTracker, BodyStream in Core).
        router.register("body.requestPermission") { @MainActor _ in
            .object(["permission": .string(await BodyTracker.requestPermission())])
        }
        router.register("body.start") { @MainActor [weak shell] args in
            guard let shell else { throw BridgeError(.failed, "The app is closing") }
            return try await shell.gameKit.startBody(try BodyKit.start(args))
        }
        router.register("body.stop") { @MainActor [weak shell] args in
            shell?.gameKit.stopBody(channel: try GameKit.channel(args))
            return .object([:])
        }
        // Bluetooth controllers (#177): the phone serves a game link to a nearby desktop (BleServer,
        // BleSession in Core).
        router.register("ble.status") { @MainActor [weak shell] _ in
            guard let shell else { throw BridgeError(.failed, "The app is closing") }
            return await shell.gameKit.ble.status()
        }
        router.register("ble.requestPermission") { @MainActor [weak shell] _ in
            guard let shell else { throw BridgeError(.failed, "The app is closing") }
            return .object(["permission": .string(await shell.gameKit.ble.requestPermission())])
        }
        router.register("ble.serve") { @MainActor [weak shell] args in
            guard let shell else { throw BridgeError(.failed, "The app is closing") }
            return try await shell.gameKit.ble.serve(name: try BleKit.serveName(args), channel: BleKit.serveChannel(args))
        }
        router.register("ble.send") { @MainActor [weak shell] args in
            let send = try BleKit.send(args)
            guard let shell else { return .object(["queued": .bool(false)]) }
            return shell.gameKit.ble.send(channel: send.channel, ch: send.ch, data: send.data)
        }
        router.register("ble.stop") { @MainActor [weak shell] args in
            shell?.gameKit.ble.stop(channel: try GameKit.channel(args))
            return .object([:])
        }
        router.register("haptics.impact") { @MainActor [weak shell] args in
            shell?.gameKit.impact(try GameKit.impactStyle(args))
            return .object([:])
        }
        router.register("haptics.notification") { @MainActor [weak shell] args in
            shell?.gameKit.notification(try GameKit.notificationType(args))
            return .object([:])
        }
        router.register("haptics.pattern") { @MainActor [weak shell] args in
            try shell?.gameKit.pattern(try GameKit.pattern(args))
            return .object([:])
        }
        router.register("screen.lockOrientation") { @MainActor [weak shell] args in
            shell?.gameKit.lockOrientation(try GameKit.orientation(args))
            return .object([:])
        }
        router.register("screen.immersive") { @MainActor [weak shell] args in
            shell?.gameKit.immersive(try GameKit.on(args))
            return .object([:])
        }
        router.register("screen.keepAwake") { @MainActor [weak shell] args in
            shell?.gameKit.keepAwake(try GameKit.on(args))
            return .object([:])
        }

        router.register("share") { @MainActor [weak shell] args in
            var items: [Any] = []
            if let text = args["text"]?.stringValue { items.append(text) }
            if let raw = args["url"]?.stringValue, let url = URL(string: raw) { items.append(url) }
            guard !items.isEmpty else { throw BridgeError(.failed, "Nothing to share") }
            guard let shell else { throw BridgeError(.failed, "Nothing to show the share sheet on") }
            // iPad: the sheet is a popover; anchor it mid-screen.
            let middle = CGRect(x: shell.webView.bounds.midX, y: shell.webView.bounds.midY, width: 0, height: 0)
            let completed = try await shell.presentShareSheet(items: items, title: args["title"]?.stringValue, anchor: middle, arrows: [])
            return .object(["completed": .bool(completed)])
        }

        // What the Share button shares on this page, or whether it shows (#61).
        router.register("share.page") { @MainActor [weak shell] args in
            try shell?.setPageShare(args)
            return .object([:])
        }
    }
}
