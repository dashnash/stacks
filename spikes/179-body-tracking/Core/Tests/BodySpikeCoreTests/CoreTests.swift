import XCTest
@testable import BodySpikeCore

final class CoreTests: XCTestCase {
    private func body(_ joints: [Joint], confidence: Double = 0.9, at p: Point = Point(0.5, 0.5)) -> TrackedBody {
        TrackedBody(Dictionary(uniqueKeysWithValues: joints.map { ($0, TrackedBody.Seen(p, confidence)) }))
    }

    private func spec(_ work: Work = .pose, _ framing: Framing = .full, seconds: Double = 60) -> RunSpec {
        RunSpec(work: work, camera: "front", framing: framing, condition: "normal", quality: "balanced", seconds: seconds)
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

    func testNineteenJointsAndEveryBoneJoinsTwo() {
        XCTAssertEqual(Joint.allCases.count, 19)
        XCTAssertEqual(Set(TrackedBody.bones.flatMap { [$0.0, $0.1] }), Set(Joint.allCases))
    }

    func testAngleUsesTheAspect() throws {
        let b = TrackedBody([.leftShoulder: .init(Point(0.5, 0.2), 1), .leftElbow: .init(Point(0.5, 0.5), 1), .leftWrist: .init(Point(0.8, 0.5), 1)])
        XCTAssertEqual(try XCTUnwrap(b.angle(.leftShoulder, .leftElbow, .leftWrist, aspect: 0.5625)), 90, accuracy: 1e-9)
        let d = TrackedBody([.leftShoulder: .init(Point(0.5, 0), 1), .leftElbow: .init(Point(0.5, 0.5), 1), .leftWrist: .init(Point(1, 0), 1)])
        XCTAssertEqual(try XCTUnwrap(d.angle(.leftShoulder, .leftElbow, .leftWrist, aspect: 1)), 45, accuracy: 1e-9)
        XCTAssertEqual(try XCTUnwrap(d.angle(.leftShoulder, .leftElbow, .leftWrist, aspect: 0.5)), atan(0.5) * 180 / .pi, accuracy: 1e-9)
    }

    func testAngleNeedsConfidentJoints() {
        var b = body([.leftShoulder, .leftElbow, .leftWrist], at: Point(0.1, 0.1))
        XCTAssertNil(b.angle(.leftShoulder, .leftElbow, .leftWrist, aspect: 1), "the joints are on one point")
        b.joints[.leftWrist] = .init(Point(0.9, 0.9), 0.1)
        XCTAssertNil(b.angle(.leftShoulder, .leftElbow, .leftWrist, aspect: 1))
    }

    func testBiggestBodyWins() {
        let near = TrackedBody([.nose: .init(Point(0.1, 0.1), 1), .leftAnkle: .init(Point(0.6, 0.9), 1)])
        let far = TrackedBody([.nose: .init(Point(0.7, 0.4), 1), .leftAnkle: .init(Point(0.8, 0.6), 1)])
        XCTAssertEqual(TrackedBody.biggest([far, near]), near)
        XCTAssertNil(TrackedBody.biggest([]))
    }

    func testTrackedNeedsThreeQuartersOfTheRequiredJoints() {
        XCTAssertEqual(Framing.full.needed, 9)
        XCTAssertEqual(Framing.upper.needed, 5)
        let nine = FrameSample(t: 0, latencyMs: 1, visionMs: 1, people: 1, body: body(Array(Framing.full.required.prefix(9))))
        let eight = FrameSample(t: 0, latencyMs: 1, visionMs: 1, people: 1, body: body(Array(Framing.full.required.prefix(8))))
        XCTAssertTrue(nine.tracked(spec()))
        XCTAssertFalse(eight.tracked(spec()))
        XCTAssertTrue(eight.tracked(spec(.pose, .upper)), "the six arm joints come first")
        XCTAssertFalse(nine.tracked(spec(.both)), "no outline")
        XCTAssertTrue(FrameSample(t: 0, latencyMs: 1, visionMs: 1, coverage: 0.2, outlinePoints: 64).tracked(spec(.outline)))
        XCTAssertFalse(FrameSample(t: 0, latencyMs: 1, visionMs: 1, coverage: 0.005, outlinePoints: 64).tracked(spec(.outline)))
    }

    func testAspectFill() {
        // 720x1280 in a 360x780 view: the height fills, the sides are cut equally.
        let image = (w: 720.0, h: 1280.0), view = (w: 360.0, h: 780.0)
        XCTAssertEqual(aspectFill(Point(0.5, 0.5), image: image, view: view, mirrored: false), Point(180, 390))
        let left = aspectFill(Point(0, 0), image: image, view: view, mirrored: false)
        XCTAssertEqual(left.y, 0, accuracy: 1e-9)
        XCTAssertEqual(left.x, (360 - 780 * 720 / 1280) / 2, accuracy: 1e-9)
        let right = aspectFill(Point(1, 0), image: image, view: view, mirrored: true)
        XCTAssertEqual(right.x, left.x, accuracy: 1e-9)
    }

    private func grid(_ rows: [String]) -> MaskGrid {
        MaskGrid(width: rows[0].count, height: rows.count, on: rows.joined().map { $0 == "#" })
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

    func testOutlineHasTheAskedPointsInsideTheImage() {
        let o = grid(["......", ".####.", ".####.", ".####.", "......"]).outline(points: 64)
        XCTAssertEqual(o.count, 64)
        XCTAssertTrue(o.allSatisfy { $0.x > 0 && $0.x < 1 && $0.y > 0 && $0.y < 1 })
    }

    func testMaskGridReadsPaddedRows() {
        // 4x2 with 3 bytes of padding that must not be read as person.
        let bytes: [UInt8] = [0, 255, 255, 0, 255, 255, 255, 0, 127, 128, 0, 255, 255, 255]
        let g = bytes.withUnsafeBufferPointer { MaskGrid(mask: $0.baseAddress!, width: 4, height: 2, bytesPerRow: 7) }
        XCTAssertEqual(g, grid([".##.", "..#."]))
        XCTAssertEqual(g.coverage, 3.0 / 8, accuracy: 1e-9)
    }

    func testMaskGridShrinksBigMasks() {
        let bytes = [UInt8](repeating: 255, count: 768 * 1024)
        let g = bytes.withUnsafeBufferPointer { MaskGrid(mask: $0.baseAddress!, width: 768, height: 1024, bytesPerRow: 768) }
        XCTAssertEqual([g.width, g.height], [96, 128])
        XCTAssertEqual(g.coverage, 1)
    }

    func testResampleIsEven() {
        let square = [Point(0, 0), Point(1, 0), Point(1, 1), Point(0, 1)]
        XCTAssertEqual(resample(square, 8), [Point(0, 0), Point(0.5, 0), Point(1, 0), Point(1, 0.5), Point(1, 1), Point(0.5, 1), Point(0, 1), Point(0, 0.5)])
    }

    func testRates() {
        var r = RunRecorder(spec())
        let full = body(Framing.full.required)
        for i in 0..<1800 {
            if i % 10 == 9 {
                r.drop(.late, t: Double(i) / 30)
            } else {
                r.add(FrameSample(t: Double(i) / 30, latencyMs: Double(i % 10), visionMs: 5, people: i % 10 == 0 ? 0 : 1, body: i % 10 == 0 ? nil : full))
            }
        }
        r.add(FrameSample(t: -0.1, latencyMs: 999, visionMs: 999))
        r.drop(.late, t: -0.1)
        let s = r.summary(seconds: 60)
        XCTAssertEqual(s.captureRate, 30, accuracy: 1e-9)
        XCTAssertEqual(s.processedRate, 27, accuracy: 1e-9)
        XCTAssertEqual(s.trackedRate, 24, accuracy: 1e-9)
        XCTAssertEqual(s.drops[.late], 180)
        XCTAssertEqual(s.latencyP95, 8)
        XCTAssertEqual(s.noneShare, 1.0 / 9, accuracy: 1e-9)
        XCTAssertEqual(s.allRequiredShare, 8.0 / 9, accuracy: 1e-9)
        XCTAssertEqual(s.meanJoints, 12 * 8.0 / 9, accuracy: 1e-9)
        XCTAssertTrue(s.windows.isEmpty, "a 60 s run has no minutes")
    }

    func testFailedFramesCountAsCapturedNotProcessed() {
        var r = RunRecorder(spec())
        r.add(FrameSample(t: 0, latencyMs: 10, visionMs: 5))
        r.fail(t: 0.5)
        let s = r.summary(seconds: 1)
        XCTAssertEqual(s.captureRate, 2)
        XCTAssertEqual(s.processedRate, 1)
        XCTAssertTrue(s.row().contains("| 0 / 0 / 0 / 0 / 1 |"))
    }

    func testThermalKeepsChangesAndTheWorst() {
        var r = RunRecorder(spec())
        for (t, state) in [(0.0, "nominal"), (5, "nominal"), (10, "serious"), (15, "fair")] { r.thermal(state, t: t) }
        let s = r.summary(seconds: 20)
        XCTAssertEqual(s.thermal.map(\.state), ["nominal", "serious", "fair"])
        XCTAssertEqual(s.worstThermal, "serious")
        XCTAssertTrue(s.row().hasSuffix("| nominal / serious / fair |"))
    }

    func testMinutesOfALongRun() {
        var r = RunRecorder(spec(.pose, .full, seconds: 600))
        r.thermal("nominal", t: 0)
        r.thermal("fair", t: 70)
        for i in 0..<3000 { r.add(FrameSample(t: Double(i) / 30, latencyMs: i < 1800 ? 10 : 20, visionMs: 5)) }
        r.drop(.late, t: 30)
        let w = r.summary(seconds: 100).windows
        XCTAssertEqual(w.map(\.from), [0, 60])
        XCTAssertEqual(w.map(\.p95), [10, 20])
        XCTAssertEqual(w.map(\.thermal), ["nominal", "fair"])
        XCTAssertEqual(w[0].capture, 1801.0 / 60, accuracy: 1e-9)
        XCTAssertEqual(w[1].capture, 30, accuracy: 1e-9)
    }

    func testTargetJumps() {
        var r = RunRecorder(spec())
        for (t, x) in [(0.0, 0.2), (0.03, 0.22), (0.06, 0.8), (1.0, 0.2)] {
            r.add(FrameSample(t: t, latencyMs: 1, visionMs: 1, people: 2, body: body([.nose], at: Point(x, 0.5))))
        }
        XCTAssertEqual(r.summary(seconds: 1).jumps, 1, "a slow move and a gap aren't jumps")
    }

    func testEmptyRunAndReport() {
        let s = RunRecorder(spec(.outline)).summary(seconds: 0)
        let cells = s.row().components(separatedBy: " | ").count
        XCTAssertEqual(cells, RunSummary.header.components(separatedBy: "\n")[0].components(separatedBy: " | ").count)
        XCTAssertTrue(s.row(note: "stopped").contains("(stopped)"))
        XCTAssertTrue(s.row().contains("- / -"))
        let text = report(device: "iPhone0,0", system: "26.0", app: "1", runs: [(s.row(), s.details())])
        XCTAssertTrue(text.contains("iPhone0,0"))
        XCTAssertFalse(s.details().contains("joints seen"))
    }
}
