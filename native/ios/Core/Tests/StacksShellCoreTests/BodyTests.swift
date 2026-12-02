import Foundation
import XCTest
@testable import StacksShellCore

/// native/protocol/v1.json's `events.body`: the frame and stats shapes, joints, degrade table and limits.
private func bodyEvents() throws -> [String: JSONValue] {
    var url = URL(fileURLWithPath: #filePath)
    for _ in 0..<5 { url.deleteLastPathComponent() } // …/native
    let file = try JSONDecoder().decode(JSONValue.self, from: Data(contentsOf: url.appendingPathComponent("protocol/v1.json")))
    guard case .object(let root) = file, case .object(let events)? = root["events"], case .object(let body)? = events["body"] else {
        throw XCTSkip("no events.body")
    }
    return body
}

private func strings(_ v: JSONValue?) -> [String] {
    guard case .array(let a)? = v else { return [] }
    return a.compactMap { $0.stringValue }
}

private func number(_ v: JSONValue?) -> Double? {
    if case .number(let n)? = v { return n }
    return nil
}

private func parse(_ json: String) throws -> [String: JSONValue] {
    guard case .object(let o) = try JSONDecoder().decode(JSONValue.self, from: Data(json.utf8)) else {
        XCTFail("not an object: \(json)")
        return [:]
    }
    return o
}

private func body(_ joints: [BodyJoint], confidence: Double = 0.9, at p: BodyXY = BodyXY(0.5, 0.5)) -> TrackedBody {
    TrackedBody(Dictionary(uniqueKeysWithValues: joints.map { ($0, TrackedBody.Seen(p, confidence)) }))
}

final class BodyProtocolTests: XCTestCase {
    func testTheJointsRequiredSetsDegradeTableAndLimitsMatchTheProtocol() throws {
        let file = try bodyEvents()
        XCTAssertEqual(strings(file["joints"]), BodyJoint.allCases.map(\.rawValue))
        guard case .object(let required)? = file["required"] else { return XCTFail("no required") }
        XCTAssertEqual(strings(required["full"]), BodyKit.Mode.full.required.map(\.rawValue))
        XCTAssertEqual(strings(required["upper"]), BodyKit.Mode.upper.required.map(\.rawValue))
        XCTAssertEqual([BodyKit.Mode.full.needed, BodyKit.Mode.upper.needed], [9, 5])
        guard case .array(let table)? = file["degrade"] else { return XCTFail("no degrade") }
        XCTAssertEqual(table.count, BodyDegrade.table.count)
        for (row, step) in zip(table, BodyDegrade.table) {
            guard case .object(let r) = row else { return XCTFail("bad row") }
            XCTAssertEqual(r["thermal"]?.stringValue, step.thermal)
            XCTAssertEqual(number(r["level"]), Double(step.level))
            XCTAssertEqual(number(r["maxHz"]), Double(step.maxHz))
            XCTAssertEqual(number(r["outlineEvery"]), Double(step.outlineEvery))
        }
        XCTAssertEqual(number(file["maxFrameBytes"]), Double(BodyKit.maxFrameBytes))
        XCTAssertEqual(number(file["maxFramesPerBatch"]), Double(BodyKit.maxFramesPerBatch))
        XCTAssertEqual(number(file["recoverSeconds"]), BodyDegrade.recoverSeconds)
    }

    /// No picture crosses the bridge: what the stream writes has only the protocol's keys.
    func testTheStreamWritesOnlyTheProtocolsKeys() throws {
        let file = try bodyEvents()
        let frameKeys = Set(strings(file["frameKeys"])), statsKeys = Set(strings(file["statsKeys"])), batchKeys = Set(strings(file["batchKeys"]))
        var s = BodyStream(BodyKit.Start(outline: true))
        _ = s.take(captured: 10, now: 10)
        let outline = (0..<64).map { BodyXY(Double($0) / 64, 0.5) }
        s.add(captured: 10, now: 10.02, visionMs: 17, bodies: [body(BodyJoint.allCases)], outline: outline)
        s.finish(.cancelled, "Stopped")
        let batch = try parse(try XCTUnwrap(s.flush(now: 10.05)))
        XCTAssertEqual(Set(batch.keys), batchKeys)
        guard case .array(let frames)? = batch["frames"], case .object(let frame)? = frames.first, case .object(let stats)? = batch["stats"] else {
            return XCTFail("no frame or stats")
        }
        XCTAssertEqual(Set(frame.keys), frameKeys)
        XCTAssertEqual(Set(stats.keys), statsKeys)
        guard case .object(let joints)? = frame["joints"] else { return XCTFail("no joints") }
        XCTAssertEqual(Set(joints.keys), Set(BodyJoint.allCases.map(\.rawValue)))
        for case .object(let p) in joints.values { XCTAssertEqual(Set(p.keys), ["x", "y", "c"]) }
        XCTAssertEqual(batch["end"], .object(["code": .string("cancelled"), "message": .string("Stopped")]))
    }

    func testTheProtocolsExampleArgsParse() throws {
        let s = try BodyKit.start(["mode": .string("upper"), "outline": .bool(true), "outlinePoints": .number(64), "hz": .number(30), "minConfidence": .number(0.3), "camera": .string("front"), "preview": .string("inset"), "prompt": .string("Sit back until both hands show")])
        XCTAssertEqual(s, BodyKit.Start(mode: .upper, outline: true, outlinePoints: 64, hz: 30, minConfidence: 0.3, preview: .inset, prompt: "Sit back until both hands show"))
        XCTAssertEqual(BodyKit.started(channel: "body-1", s), .object(["channel": .string("body-1"), "hz": .number(30), "size": .object(["w": .number(720), "h": .number(1280)]), "camera": .string("front")]))
    }
}

final class BodyKitTests: XCTestCase {
    func testStartDefaultsAndClamps() throws {
        XCTAssertEqual(try BodyKit.start([:]), BodyKit.Start())
        XCTAssertEqual(BodyKit.Start().framingLine, "Step back until your feet show")
        let s = try BodyKit.start(["hz": .number(60), "outlinePoints": .number(4), "minConfidence": .number(2), "mode": .string("upper"), "prompt": .string(String(repeating: "x", count: 200))])
        XCTAssertEqual([s.hz, s.outlinePoints], [30, 16])
        XCTAssertEqual(s.minConfidence, 0.9)
        XCTAssertEqual(s.prompt?.count, 120)
        XCTAssertEqual(try BodyKit.start(["mode": .string("upper")]).framingLine, "Sit back until both hands show")
        let low = try BodyKit.start(["hz": .number(1), "outlinePoints": .number(999), "minConfidence": .number(0)])
        XCTAssertEqual([low.hz, low.outlinePoints], [10, 128])
        XCTAssertEqual(low.minConfidence, 0.1)
        XCTAssertEqual(try BodyKit.start(["outline": .string("yes"), "preview": .string("weird"), "hz": .string("fast")]), BodyKit.Start())
        // Out of Int's range: clamped, not a crash.
        let huge = try BodyKit.start(["hz": .number(1e20), "outlinePoints": .number(-1e300)])
        XCTAssertEqual([huge.hz, huge.outlinePoints], [30, 16])
    }

    func testOnlyTheFrontCamera() {
        XCTAssertThrowsError(try BodyKit.start(["camera": .string("back")])) { e in
            XCTAssertEqual((e as? BridgeError)?.code, .unsupported)
        }
        XCTAssertNoThrow(try BodyKit.start(["camera": .string("front")]))
    }
}

final class BodyFrameTests: XCTestCase {
    func testVisionPointsFlipToTopLeftAndConfidenceZeroIsLeftOut() {
        let b = TrackedBody(vision: [(.nose, x: 0.5, y: 0.8, confidence: 0.9), (.leftWrist, x: 0.7, y: 0.4, confidence: 0), (.rightWrist, x: .nan, y: 0.4, confidence: 0.5)])
        XCTAssertEqual(b.joints[.nose]?.point.y ?? 0, 0.2, accuracy: 1e-12)
        XCTAssertNil(b.joints[.leftWrist])
        XCTAssertNil(b.joints[.rightWrist])
    }

    func testTheFrameDropsUnsureJointsRoundsAndClamps() throws {
        var b = body([.nose, .leftWrist])
        b.joints[.nose] = .init(BodyXY(0.123456, 1.2), 0.98765)
        b.joints[.leftWrist] = .init(BodyXY(0.4, 0.4), 0.29)
        let f = BodyFrame(t: 1.23456, captured: 5, people: 2, body: b, outline: [BodyXY(0.1, 0.1), BodyXY(0.9, 0.1), BodyXY(-0.5, 0.9)])
        let json = f.json(minConfidence: 0.3, ms: 61.27)
        XCTAssertEqual(json, #"{"t":1.235,"ms":61.3,"size":{"w":720,"h":1280},"people":2,"joints":{"nose":{"x":0.123,"y":1,"c":0.99}},"outline":[[0.1,0.1],[0.9,0.1],[0,0.9]]}"#)
    }

    func testNobodyMeansNoJointsAndNoOutline() throws {
        let f = BodyFrame(t: 0, captured: 0, people: 0, body: nil, outline: [BodyXY(0.1, 0.1), BodyXY(0.9, 0.1), BodyXY(0.5, 0.9)])
        XCTAssertEqual(f.json(minConfidence: 0.3, ms: 0), #"{"t":0,"ms":0,"size":{"w":720,"h":1280},"people":0,"joints":{}}"#)
    }

    func testTheLargestPossibleFrameIsUnder4KB() {
        var b = TrackedBody([:])
        for j in BodyJoint.allCases { b.joints[j] = .init(BodyXY(0.123456, 0.654321), 0.876) }
        let outline = (0..<200).map { BodyXY(0.1 + Double($0) * 0.0037, 0.987654) }
        let json = BodyFrame(t: 12345.6789, captured: 0, people: 9, body: b, outline: outline).json(minConfidence: 0.1, ms: 12345.67)
        XCTAssertLessThan(json.utf8.count, BodyKit.maxFrameBytes)
        XCTAssertEqual(json.components(separatedBy: "],[").count, BodyKit.maxPoints) // capped at 128 points
    }

    func testTheBiggestBodyIsFollowedAndTrackedNeedsThreeQuarters() {
        let near = TrackedBody([.nose: .init(BodyXY(0.1, 0.1), 1), .leftAnkle: .init(BodyXY(0.6, 0.9), 1)])
        let far = TrackedBody([.nose: .init(BodyXY(0.7, 0.4), 1), .leftAnkle: .init(BodyXY(0.8, 0.6), 1)])
        XCTAssertEqual(TrackedBody.biggest([far, near], threshold: 0.3), near)
        XCTAssertNil(TrackedBody.biggest([], threshold: 0.3))
        let full = BodyKit.Mode.full.required
        XCTAssertTrue(body(Array(full.prefix(9))).tracked(.full, threshold: 0.3))
        XCTAssertFalse(body(Array(full.prefix(8))).tracked(.full, threshold: 0.3))
        XCTAssertTrue(body(Array(full.prefix(5))).tracked(.upper, threshold: 0.3), "the six arm joints come first")
        XCTAssertFalse(body(Array(full.prefix(4))).tracked(.upper, threshold: 0.3))
        XCTAssertFalse(body(full, confidence: 0.2).tracked(.full, threshold: 0.3))
        XCTAssertFalse(BodyKit.Mode.upper.required.contains(.leftHip), "seated has no waist")
    }
}

/// Ported from the #179 Phase 0 spike's tests.
final class OutlineTests: XCTestCase {
    private func grid(_ rows: [String]) -> MaskGrid {
        MaskGrid(width: rows[0].count, height: rows.count, on: rows.joined().map { $0 == "#" })
    }

    func testPercentileIsNearestRank() {
        XCTAssertNil(percentile([], 95))
        XCTAssertEqual(percentile([7], 95), 7)
        let v = (1...100).map(Double.init).shuffled()
        XCTAssertEqual(percentile(v, 50), 50)
        XCTAssertEqual(percentile(v, 95), 95)
        XCTAssertEqual(percentile(v, 0), 1)
        XCTAssertEqual(percentile(v, 100), 100)
    }

    func testBoundaryOfARectangle() {
        let b = grid(["......", ".####.", ".####.", ".####.", "......"]).boundary()
        XCTAssertEqual(b.count, 10)
        XCTAssertEqual(Set(b.map { "\($0.x),\($0.y)" }).count, 10)
        XCTAssertFalse(b.contains { $0 == (2, 2) })
    }

    func testBoundaryIgnoresHolesAndSmallBlobsAndReachesTheEdges() {
        let ring = grid(["#####", "#...#", "#...#", "#####"]).boundary()
        XCTAssertEqual(Set(ring.map { "\($0.x),\($0.y)" }).count, 14)
        let two = grid(["#.....", "......", "...###", "...###"]).boundary()
        XCTAssertTrue(two.allSatisfy { $0.x >= 3 && $0.y >= 2 })
    }

    func testThinShapesEnd() {
        let line = grid([".....", ".###.", "....."]).boundary()
        XCTAssertEqual(line.count, 4, "out along the line and back")
        let tee = grid(["#####", "..#..", "..#.."]).boundary()
        XCTAssertEqual(Set(tee.map { "\($0.x),\($0.y)" }).count, 7)
        XCTAssertEqual(grid(["...", ".#.", "..."]).boundary().count, 1)
        XCTAssertTrue(grid(["...", "..."]).boundary().isEmpty)
        XCTAssertTrue(grid(["...", ".#."]).outline().isEmpty)
    }

    func testRandomBlobsAlwaysTraceClosedPaths() {
        var rng = SystemRandomNumberGenerator()
        for _ in 0..<300 {
            let w = Int.random(in: 2...12, using: &rng), h = Int.random(in: 2...12, using: &rng)
            let g = MaskGrid(width: w, height: h, on: (0..<(w * h)).map { _ in Bool.random(using: &rng) })
            let b = g.boundary()
            XCTAssertLessThan(b.count, 8 * w * h, "ran into the step limit")
            guard b.count > 1 else { continue }
            for (p, q) in zip(b, Array(b.dropFirst()) + [b[0]]) {
                XCTAssertTrue(abs(p.x - q.x) <= 1 && abs(p.y - q.y) <= 1)
            }
        }
    }

    func testOutlineHasTheAskedPointsInsideThePictureClockwise() {
        let o = grid(["......", ".####.", ".####.", ".####.", "......"]).outline(points: 64)
        XCTAssertEqual(o.count, 64)
        XCTAssertTrue(o.allSatisfy { $0.x > 0 && $0.x < 1 && $0.y > 0 && $0.y < 1 })
        // Shoelace with y down: positive is clockwise on screen.
        let area = zip(o, Array(o.dropFirst()) + [o[0]]).reduce(0.0) { $0 + $1.0.x * $1.1.y - $1.1.x * $1.0.y }
        XCTAssertGreaterThan(area, 0)
    }

    func testMaskGridReadsPaddedRows() {
        // 4x2 with 3 bytes of padding that must not be read as person.
        let bytes: [UInt8] = [0, 255, 255, 0, 255, 255, 255, 0, 127, 128, 0, 255, 255, 255]
        let g = bytes.withUnsafeBufferPointer { MaskGrid(mask: $0.baseAddress!, width: 4, height: 2, bytesPerRow: 7) }
        XCTAssertEqual(g, grid([".##.", "..#."]))
        XCTAssertEqual(g.coverage, 3.0 / 8, accuracy: 1e-9)
    }

    func testMaskGridShrinksBigMasks() {
        let bytes = [UInt8](repeating: 255, count: 384 * 512)
        let g = bytes.withUnsafeBufferPointer { MaskGrid(mask: $0.baseAddress!, width: 384, height: 512, bytesPerRow: 384) }
        XCTAssertEqual([g.width, g.height], [96, 128])
        XCTAssertEqual(g.coverage, 1)
    }

    func testResampleIsEven() {
        let square = [BodyXY(0, 0), BodyXY(1, 0), BodyXY(1, 1), BodyXY(0, 1)]
        XCTAssertEqual(resample(square, 8), [BodyXY(0, 0), BodyXY(0.5, 0), BodyXY(1, 0), BodyXY(1, 0.5), BodyXY(1, 1), BodyXY(0.5, 1), BodyXY(0, 1), BodyXY(0, 0.5)])
    }
}

final class BodyDegradeTests: XCTestCase {
    func testRisesAtOnceAndFallsOneStepAfter30sCooler() {
        var d = BodyDegrade()
        XCTAssertEqual(d.update("nominal", now: 0), 0)
        XCTAssertEqual(d.update("critical", now: 1), 3)
        XCTAssertEqual(d.hz(asked: 30), 15)
        XCTAssertEqual(d.outlineEvery, 0)
        XCTAssertEqual(d.update("nominal", now: 2), 3)
        XCTAssertEqual(d.update("nominal", now: 31), 3)
        XCTAssertEqual(d.update("nominal", now: 32), 2)
        XCTAssertEqual(d.hz(asked: 30), 30)
        XCTAssertEqual(d.update("nominal", now: 61), 2)
        XCTAssertEqual(d.update("nominal", now: 62), 1)
        XCTAssertEqual(d.hz(asked: 20), 20)
        XCTAssertEqual(d.outlineEvery, 2)
        XCTAssertEqual(d.update("serious", now: 63), 2, "warmer again: straight back up")
        XCTAssertEqual(d.update("fair", now: 64), 2)
        XCTAssertEqual(d.update("fair", now: 94), 1)
        XCTAssertEqual(d.update("fair", now: 200), 1, "fair holds level 1")
        XCTAssertEqual(d.update("unknown", now: 230), 1)
        XCTAssertEqual(d.update("unknown", now: 260), 0)
    }
}

final class BodyStreamTests: XCTestCase {
    private let all = [body(BodyJoint.allCases)]

    func testThirtyAFrameCameraKeepsEveryFrameDespiteJitterAndCriticalHalvesIt() {
        var s = BodyStream(BodyKit.Start())
        var kept = 0
        for i in 0..<300 {
            let t = Double(i) / 30 + (i % 2 == 0 ? 0.003 : -0.003)
            if s.take(captured: t, now: t).process { kept += 1 }
        }
        XCTAssertEqual(kept, 300)
        s.thermal("critical", now: 10)
        kept = 0
        for i in 300..<600 {
            let t = Double(i) / 30
            if s.take(captured: t, now: t).process { kept += 1 }
        }
        XCTAssertEqual(kept, 150)
        XCTAssertEqual(s.hz, 15)
    }

    func testTheOutlineFollowsTheDegradeLevel() {
        var s = BodyStream(BodyKit.Start(outline: true))
        func outlines(_ from: Int) -> Int {
            (from..<(from + 30)).filter { s.take(captured: Double($0) / 30, now: Double($0) / 30).outline }.count
        }
        XCTAssertEqual(outlines(0), 30)
        XCTAssertTrue(s.outlineOn)
        s.thermal("fair", now: 1)
        XCTAssertEqual(outlines(30), 15)
        s.thermal("serious", now: 2)
        XCTAssertEqual(outlines(60), 0)
        XCTAssertFalse(s.outlineOn)
        var noOutline = BodyStream(BodyKit.Start(outline: false))
        XCTAssertFalse(noOutline.take(captured: 0, now: 0).outline)
    }

    func testFlushSendsFramesSinceTheLastTickWithTheirLatencyAndStatsOnceASecond() throws {
        var s = BodyStream(BodyKit.Start(mode: .upper))
        XCTAssertNotNil(s.flush(now: 99.9), "stats straight away")
        XCTAssertNil(s.flush(now: 99.95), "nothing new")
        _ = s.take(captured: 100, now: 100.01)
        s.add(captured: 100, now: 100.03, visionMs: 16, bodies: all, outline: nil)
        let batch = try parse(try XCTUnwrap(s.flush(now: 100.06)))
        XCTAssertNil(batch["stats"])
        guard case .array(let frames)? = batch["frames"], case .object(let f)? = frames.first else { return XCTFail("no frame") }
        XCTAssertEqual(number(f["ms"]) ?? 0, 60, accuracy: 0.05)
        XCTAssertEqual(number(f["t"]), 0)
        XCTAssertNil(s.flush(now: 100.07))
        let later = try parse(try XCTUnwrap(s.flush(now: 100.95)))
        guard case .object(let stats)? = later["stats"] else { return XCTFail("no stats") }
        XCTAssertEqual(stats["state"]?.stringValue, "running")
        XCTAssertEqual(number(stats["processed"]), 1)
        XCTAssertEqual(number(stats["tracked"]), 1)
        XCTAssertEqual(stats["latency"], .object(["p50": .number(60), "p95": .number(60)]))
        XCTAssertEqual(stats["vision"], .object(["p50": .number(16), "p95": .number(16)]))
    }

    func testAStalledPageGetsOnlyTheNewestFrames() throws {
        var s = BodyStream(BodyKit.Start())
        _ = s.flush(now: 0)
        for i in 0..<10 {
            let t = Double(i) / 30
            _ = s.take(captured: t, now: t)
            s.add(captured: t, now: t, visionMs: 10, bodies: all, outline: nil)
        }
        let batch = try parse(try XCTUnwrap(s.flush(now: 0.4)))
        guard case .array(let frames)? = batch["frames"] else { return XCTFail("no frames") }
        XCTAssertEqual(frames.count, BodyKit.maxFramesPerBatch)
        guard case .object(let last)? = frames.last else { return XCTFail() }
        XCTAssertEqual(number(last["t"]) ?? 0, 0.3, accuracy: 0.001)
    }

    func testStatsCountCaptureProcessedDropsAndFailuresOverTheLastSecond() throws {
        var s = BodyStream(BodyKit.Start(mode: .upper))
        _ = s.flush(now: 0)
        for i in 1...30 {
            let t = Double(i) / 30
            guard s.take(captured: t, now: t).process else { continue }
            if i % 10 == 0 {
                s.failed(now: t)
            } else {
                s.add(captured: t, now: t, visionMs: 18, bodies: i % 3 == 0 ? [body([.nose])] : all, outline: nil)
            }
        }
        s.dropped(.late, now: 1)
        s.dropped(.outOfBuffers, now: 1)
        let batch = try parse(try XCTUnwrap(s.flush(now: 1.0001)))
        guard case .object(let stats)? = batch["stats"], case .object(let drops)? = stats["drops"] else { return XCTFail("no stats") }
        XCTAssertEqual(number(stats["captured"]), 32, "30 delivered (3 of them failed) and 2 dropped by the camera")
        XCTAssertEqual(number(stats["processed"]), 27)
        XCTAssertEqual(number(stats["tracked"]), 18)
        XCTAssertEqual(drops, ["late": .number(1), "outOfBuffers": .number(1), "discontinuity": .number(0), "other": .number(0), "failed": .number(3)])
        XCTAssertEqual(stats["thermal"]?.stringValue, "nominal")
        XCTAssertEqual(number(stats["level"]), 0)
    }

    func testTheEndComesOnceAndStateChangesSendStatsSoon() throws {
        var s = BodyStream(BodyKit.Start())
        _ = s.flush(now: 0)
        s.state = "paused"
        s.statsSoon()
        let paused = try parse(try XCTUnwrap(s.flush(now: 0.1)))
        guard case .object(let stats)? = paused["stats"] else { return XCTFail("no stats") }
        XCTAssertEqual(stats["state"]?.stringValue, "paused")
        s.finish(.failed, "The camera stopped")
        s.finish(.cancelled, "Stopped")
        XCTAssertTrue(s.ended)
        let end = try parse(try XCTUnwrap(s.flush(now: 0.2)))
        XCTAssertEqual(end["end"], .object(["code": .string("failed"), "message": .string("The camera stopped")]))
    }
}

final class BodyRouterTests: XCTestCase {
    func testOnlyAnAppThatDeclaredBodyMayTrack() async {
        let policy = NavigationPolicy(rootDomain: "dashnash.ninja", otherRoots: ["test.dashnash.ninja"])
        let config = NativeConfig(protocol: 1, minShellVersion: "1.0.0", authHost: policy.authHost, apps: [
            .init(slug: "gyro-gym", name: "Gyro Gym", host: "gyro-gym.dashnash.ninja", native: ["motion", "body"]),
            .init(slug: "sky-shot", name: "Whee", host: "sky-shot.dashnash.ninja", native: ["motion", "camera"]),
        ])
        let r = BridgeRouter(authHost: policy.authHost, isOurHost: policy.isOurHost, allows: { config.capabilities(forHost: $0).contains($1) })
        for name in ["body.requestPermission", "body.start", "body.stop"] { r.register(name) { _ in .object([:]) } }
        let gyro = FrameInfo(scheme: "https", host: "gyro-gym.dashnash.ninja", isMainFrame: true)
        for name in ["body.requestPermission", "body.start", "body.stop"] {
            let ok = await r.handle(BridgeRequest(name: name), from: gyro)
            XCTAssertEqual(ok, .ok(.object([:])), name)
        }
        let refused: [FrameInfo] = [
            FrameInfo(scheme: "https", host: "sky-shot.dashnash.ninja", isMainFrame: true), // declared camera, not body
            FrameInfo(scheme: "https", host: "hello.dashnash.ninja", isMainFrame: true),
            FrameInfo(scheme: "https", host: "auth.dashnash.ninja", isMainFrame: true),
            FrameInfo(scheme: "https", host: "gyro-gym.dashnash.ninja", isMainFrame: false),
        ]
        for frame in refused {
            let reply = await r.handle(BridgeRequest(name: "body.start"), from: frame)
            guard case .error(let e) = reply else { return XCTFail("body.start from \(frame) was allowed") }
            XCTAssertEqual(e.code, .forbidden, "\(frame)")
        }
        XCTAssertEqual(BridgeProtocol.capabilities["body.start"], "body")
    }
}
