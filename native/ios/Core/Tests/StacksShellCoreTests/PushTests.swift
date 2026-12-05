import Foundation
import XCTest
@testable import StacksShellCore

final class PushTests: XCTestCase {
    func testTokensAreLowerCaseHex() {
        XCTAssertEqual(Push.tokenHex(Data([0x00, 0x0A, 0xFF, 0x7B])), "000aff7b")
    }

    func testBadgeCountClampsWhatThePageSends() {
        XCTAssertEqual(Push.badgeCount(3), 3)
        XCTAssertEqual(Push.badgeCount(2.6), 3)
        XCTAssertEqual(Push.badgeCount(-5), 0)
        // Huge values must clamp, not trap when converted to Int.
        XCTAssertEqual(Push.badgeCount(1e20), Int(Int32.max))
        XCTAssertEqual(Push.badgeCount(-1e300), 0)
        XCTAssertEqual(Push.badgeCount(.nan), 0)
    }

    func testXcodeBuildsUseTheSandbox() {
        XCTAssertEqual(Push.environment(apsEnvironment: "development"), "sandbox")
        XCTAssertEqual(Push.environment(apsEnvironment: ""), "sandbox")
        XCTAssertEqual(Push.environment(apsEnvironment: "production"), "production")
    }

    func testATappedNotificationOpensItsHttpsLinkOnly() {
        XCTAssertEqual(Push.url(from: ["url": "https://auth.dashnash.ninja/#/admin/access?app=club"])?.absoluteString, "https://auth.dashnash.ninja/#/admin/access?app=club")
        XCTAssertNil(Push.url(from: ["url": "javascript:alert(1)"]))
        XCTAssertNil(Push.url(from: ["url": "http://hello.dashnash.ninja/"]))
        XCTAssertNil(Push.url(from: ["aps": ["badge": 1]]))
    }

    func testSettingsReadThePushEnvironment() {
        let settings = ShellSettings(info: ["StacksRootDomain": "dashnash.ninja", "StacksPushEnvironment": "production"])
        XCTAssertEqual(settings?.pushEnvironment, "production")
        XCTAssertEqual(ShellSettings(info: ["StacksRootDomain": "dashnash.ninja"])?.pushEnvironment, "sandbox")
    }
}

final class PushActionTests: XCTestCase {
    func testButtonsMapToThePlatformsActions() {
        XCTAssertEqual(PushAction.action(forIdentifier: "APPROVE"), "approve")
        XCTAssertEqual(PushAction.action(forIdentifier: "DENY"), "deny")
        XCTAssertNil(PushAction.action(forIdentifier: "com.apple.UNNotificationDefaultActionIdentifier"))
    }

    func testTheTokenComesFromTheNotification() {
        XCTAssertEqual(PushAction.token(from: ["actionToken": "spa_abc", "url": "https://x/"]), "spa_abc")
        XCTAssertNil(PushAction.token(from: ["url": "https://x/"]))
    }

    func testThePressGoesToThePortalHostWithTheDeviceSecret() throws {
        XCTAssertEqual(PushAction.url(authHost: "auth.dashnash.ninja", deviceId: "5f2c-8e1a")?.absoluteString, "https://auth.dashnash.ninja/api/devices/5f2c-8e1a/actions")
        XCTAssertEqual(PushAction.url(authHost: "auth.dashnash.ninja", deviceId: "../x")?.absoluteString, "https://auth.dashnash.ninja/api/devices/..%2Fx/actions")
        let body = try PushAction.body(secret: "sdv_1", token: "spa_2", action: "approve")
        XCTAssertEqual(String(data: body, encoding: .utf8), #"{"action":"approve","secret":"sdv_1","token":"spa_2"}"#)
    }
}

final class BuildCommitTests: XCTestCase {
    func testSettingsReadTheCommitCIBuiltFrom() {
        let ci = ShellSettings(info: ["StacksRootDomain": "dashnash.ninja", "StacksGitCommit": "0123456789abcdef0123456789abcdef01234567"])
        XCTAssertEqual(ci?.commit, "0123456789abcdef0123456789abcdef01234567")
        XCTAssertEqual(ShellSettings(info: ["StacksRootDomain": "dashnash.ninja"])?.commit, "")
    }
}
