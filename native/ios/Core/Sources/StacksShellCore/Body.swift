import Foundation

/// `body.*` (native/protocol/v1.json, #179): track the person in front of the front camera and
/// stream coordinates to the page, never a picture. Everything here is tested on Linux; the app's
/// `BodyTracker` only drives the camera and Vision and feeds `BodyStream`.
public enum BodyKit {
    public static let minHz = 10
    public static let maxHz = 30
    public static let minPoints = 16
    public static let maxPoints = 128
    public static let defaultPoints = 64
    public static let minConfidence = 0.1
    public static let maxConfidence = 0.9
    public static let defaultConfidence = 0.3
    public static let maxPromptLength = 120
    /// No frame's JSON may be longer (the room's input message limit, so Phase 2 can forward one as is).
    public static let maxFrameBytes = 4096
    /// A batch keeps at most this many frames; older ones are dropped when the page stalls.
    public static let maxFramesPerBatch = 4
    /// The upright portrait picture the coordinates are fractions of (1280x720 turned).
    public static let size = (w: 720, h: 1280)

    public enum Mode: String, Sendable {
        case full, upper

        /// The joints a pose needs (the head is in neither; seated has no waist: Phase 0 never saw it).
        public var required: [BodyJoint] {
            let arms: [BodyJoint] = [.leftShoulder, .rightShoulder, .leftElbow, .rightElbow, .leftWrist, .rightWrist]
            return self == .upper ? arms : arms + [.leftHip, .rightHip, .leftKnee, .rightKnee, .leftAnkle, .rightAnkle]
        }

        /// Three quarters of them: 9 of 12 standing, 5 of 6 seated.
        public var needed: Int { Int((Double(required.count) * 0.75).rounded(.up)) }

        public var framingLine: String {
            self == .upper ? "Sit back until both hands show" : "Step back until your feet show"
        }
    }

    public enum Preview: String, Sendable {
        case full, inset
    }

    public struct Start: Equatable, Sendable {
        public var mode: Mode
        public var outline: Bool
        public var outlinePoints: Int
        public var hz: Int
        public var minConfidence: Double
        public var preview: Preview
        public var prompt: String?

        public init(mode: Mode = .full, outline: Bool = false, outlinePoints: Int = BodyKit.defaultPoints, hz: Int = BodyKit.maxHz, minConfidence: Double = BodyKit.defaultConfidence, preview: Preview = .full, prompt: String? = nil) {
            self.mode = mode
            self.outline = outline
            self.outlinePoints = outlinePoints
            self.hz = hz
            self.minConfidence = minConfidence
            self.preview = preview
            self.prompt = prompt
        }

        /// What the camera view says under the picture.
        public var framingLine: String { prompt ?? mode.framingLine }
    }

    /// `body.start` args, with the same defaults and clamps as `bodyArgs` in @stacks/native.
    /// `camera: "back"` is `unsupported` (front only for now).
    public static func start(_ args: [String: JSONValue]) throws -> Start {
        if args["camera"]?.stringValue == "back" { throw BridgeError(.unsupported, "Body tracking uses the front camera") }
        func number(_ key: String) -> Double? {
            guard case .number(let n)? = args[key], n.isFinite else { return nil }
            return n
        }
        var s = Start()
        s.mode = args["mode"]?.stringValue == "upper" ? .upper : .full
        if case .bool(true)? = args["outline"] { s.outline = true }
        // Clamped as Doubles first: Int(1e20) would trap, and a page must never crash the app.
        if let n = number("outlinePoints") { s.outlinePoints = Int(min(Double(maxPoints), max(Double(minPoints), n)).rounded()) }
        if let n = number("hz") { s.hz = Int(min(Double(maxHz), max(Double(minHz), n)).rounded()) }
        if let n = number("minConfidence") { s.minConfidence = min(maxConfidence, max(minConfidence, n)) }
        s.preview = args["preview"]?.stringValue == "inset" ? .inset : .full
        if let p = args["prompt"]?.stringValue, !p.isEmpty { s.prompt = String(p.prefix(maxPromptLength)) }
        return s
    }

    /// `body.start`'s answer.
    public static func started(channel: String, _ s: Start) -> JSONValue {
        .object([
            "channel": .string(channel),
            "hz": .number(Double(s.hz)),
            "size": .object(["w": .number(Double(size.w)), "h": .number(Double(size.h))]),
            "camera": .string("front"),
        ])
    }
}

/// Vision's 19 joints, by the names of `VNHumanBodyPoseObservation.JointName`, in its order.
public enum BodyJoint: String, CaseIterable, Sendable {
    case nose, leftEye, rightEye, leftEar, rightEar, neck
    case leftShoulder, rightShoulder, leftElbow, rightElbow, leftWrist, rightWrist
    case root, leftHip, rightHip, leftKnee, rightKnee, leftAnkle, rightAnkle
}

/// A point in the upright, unmirrored portrait picture: 0-1, origin top left, y down.
public struct BodyXY: Equatable, Sendable {
    public var x: Double
    public var y: Double
    public init(_ x: Double, _ y: Double) {
        self.x = x
        self.y = y
    }
}

/// One person's joints, as seen (confidence 0 means Vision has no point: left out).
public struct TrackedBody: Equatable, Sendable {
    public struct Seen: Equatable, Sendable {
        public var point: BodyXY
        public var confidence: Double
        public init(_ point: BodyXY, _ confidence: Double) {
            self.point = point
            self.confidence = confidence
        }
    }

    public var joints: [BodyJoint: Seen]

    public init(_ joints: [BodyJoint: Seen]) {
        self.joints = joints
    }

    /// From Vision's normalized points (origin bottom left, y up), which the app reads.
    public init(vision points: [(BodyJoint, x: Double, y: Double, confidence: Double)]) {
        var joints: [BodyJoint: Seen] = [:]
        for p in points where p.confidence > 0 && p.x.isFinite && p.y.isFinite {
            joints[p.0] = Seen(BodyXY(p.x, 1 - p.y), p.confidence)
        }
        self.joints = joints
    }

    /// The box round the joints at `threshold` or more: how big the person is in the picture.
    public func area(threshold: Double) -> Double {
        let pts = joints.values.filter { $0.confidence >= threshold }.map(\.point)
        guard let x0 = pts.map(\.x).min(), let x1 = pts.map(\.x).max(), let y0 = pts.map(\.y).min(), let y1 = pts.map(\.y).max() else { return 0 }
        return (x1 - x0) * (y1 - y0)
    }

    /// Vision gives one body per person and no identity across frames: follow the biggest.
    public static func biggest(_ bodies: [TrackedBody], threshold: Double) -> TrackedBody? {
        bodies.max { $0.area(threshold: threshold) < $1.area(threshold: threshold) }
    }

    /// Does it have three quarters of the mode's joints at `threshold`?
    public func tracked(_ mode: BodyKit.Mode, threshold: Double) -> Bool {
        mode.required.filter { (joints[$0]?.confidence ?? 0) >= threshold }.count >= mode.needed
    }
}

/// One processed camera frame, before it goes to the page.
public struct BodyFrame: Equatable, Sendable {
    /// Seconds from the stream's start to the capture.
    public var t: Double
    /// When it was captured, on the clock `flush(now:)` is given.
    public var captured: Double
    public var people: Int
    public var body: TrackedBody?
    public var outline: [BodyXY]?

    public init(t: Double, captured: Double, people: Int, body: TrackedBody?, outline: [BodyXY]? = nil) {
        self.t = t
        self.captured = captured
        self.people = people
        self.body = body
        self.outline = outline
    }

    /// The protocol's frame (`events.body.frameKeys` only): joints below `minConfidence` left
    /// out, coordinates clamped to 0-1 with 3 decimals, confidences with 2. Nobody seen: no
    /// joints and no outline.
    public func json(minConfidence: Double, ms: Double) -> String {
        var joints: [String] = []
        if people > 0, let body {
            for j in BodyJoint.allCases {
                guard let s = body.joints[j], s.confidence >= minConfidence else { continue }
                joints.append("\"\(j.rawValue)\":{\"x\":\(BodyJSON.unit(s.point.x)),\"y\":\(BodyJSON.unit(s.point.y)),\"c\":\(BodyJSON.fixed(min(1, s.confidence), 2))}")
            }
        }
        var parts = [
            "\"t\":\(BodyJSON.fixed(t, 3))",
            "\"ms\":\(BodyJSON.fixed(max(0, ms), 1))",
            "\"size\":{\"w\":\(BodyKit.size.w),\"h\":\(BodyKit.size.h)}",
            "\"people\":\(max(0, people))",
            "\"joints\":{" + joints.joined(separator: ",") + "}",
        ]
        if people > 0, let outline, outline.count >= 3 {
            let points = outline.prefix(BodyKit.maxPoints).map { "[\(BodyJSON.unit($0.x)),\(BodyJSON.unit($0.y))]" }
            parts.append("\"outline\":[" + points.joined(separator: ",") + "]")
        }
        return "{" + parts.joined(separator: ",") + "}"
    }
}

enum BodyJSON {
    /// `v` with at most `places` decimals, as short JSON (non-finite becomes 0).
    static func fixed(_ v: Double, _ places: Int) -> String {
        guard v.isFinite else { return "0" }
        let scale = pow(10.0, Double(places))
        let r = (v * scale).rounded() / scale
        if r == 0 { return "0" }
        if r == r.rounded(), abs(r) < 1e15 { return String(Int(r)) }
        return String(r)
    }

    static func unit(_ v: Double) -> String { fixed(min(1, max(0, v.isFinite ? v : 0)), 3) }

    static func string(_ s: String) -> String {
        (try? JSONEncoder().encode(s)).flatMap { String(data: $0, encoding: .utf8) } ?? "\"\""
    }
}

// MARK: - Outline

/// A person mask made small and binary, and the outline of its biggest blob (ported from the
/// #179 Phase 0 spike, with its tests).
public struct MaskGrid: Equatable, Sendable {
    public let width: Int
    public let height: Int
    public private(set) var on: [Bool]

    public init(width: Int, height: Int, on: [Bool]) {
        precondition(on.count == width * height)
        self.width = width
        self.height = height
        self.on = on
    }

    /// Samples an 8-bit mask at the middle of each cell; the long side becomes at most `longSide` cells.
    public init(mask: UnsafePointer<UInt8>, width w: Int, height h: Int, bytesPerRow: Int, longSide: Int = 128, threshold: UInt8 = 128) {
        let long = max(w, h)
        let cells = min(longSide, long)
        let gw = max(1, w * cells / max(1, long))
        let gh = max(1, h * cells / max(1, long))
        var on = [Bool](repeating: false, count: gw * gh)
        for y in 0..<gh {
            let row = min(h - 1, (2 * y + 1) * h / (2 * gh)) * bytesPerRow
            for x in 0..<gw {
                on[y * gw + x] = mask[row + min(w - 1, (2 * x + 1) * w / (2 * gw))] >= threshold
            }
        }
        self.init(width: gw, height: gh, on: on)
    }

    /// Share of the picture that is person, 0-1.
    public var coverage: Double {
        on.isEmpty ? 0 : Double(on.lazy.filter { $0 }.count) / Double(on.count)
    }

    /// The biggest 8-connected blob alone.
    func biggestBlob() -> MaskGrid? {
        var label = [Int](repeating: 0, count: on.count)
        var best = (label: 0, size: 0)
        var next = 0
        var stack: [Int] = []
        for start in on.indices where on[start] && label[start] == 0 {
            next += 1
            var size = 0
            label[start] = next
            stack.append(start)
            while let i = stack.popLast() {
                size += 1
                let x = i % width, y = i / width
                for ny in max(0, y - 1)...min(height - 1, y + 1) {
                    for nx in max(0, x - 1)...min(width - 1, x + 1) {
                        let n = ny * width + nx
                        if on[n], label[n] == 0 {
                            label[n] = next
                            stack.append(n)
                        }
                    }
                }
            }
            if size > best.size { best = (next, size) }
        }
        guard best.size > 0 else { return nil }
        return MaskGrid(width: width, height: height, on: label.map { $0 == best.label })
    }

    /// The boundary cells of the biggest blob, clockwise on screen (Moore neighbour tracing). A blob
    /// with a single cell gives that cell.
    func boundary() -> [(x: Int, y: Int)] {
        guard let blob = biggestBlob(), let first = blob.on.firstIndex(of: true) else { return [] }
        // Clockwise with y down, from east.
        let dirs = [(1, 0), (1, 1), (0, 1), (-1, 1), (-1, 0), (-1, -1), (0, -1), (1, -1)]
        func isOn(_ x: Int, _ y: Int) -> Bool {
            x >= 0 && y >= 0 && x < width && y < height && blob.on[y * width + x]
        }
        let start = (x: first % width, y: first / width)
        var p = start
        var back = 4 // came from the west: the raster scan's first cell has nothing on its left
        var firstMove: Int?
        var path: [(x: Int, y: Int)] = []
        for _ in 0..<(8 * on.count + 8) {
            guard let d = (1...8).lazy.map({ (back + $0) % 8 }).first(where: { isOn(p.x + dirs[$0].0, p.y + dirs[$0].1) }) else {
                return [p]
            }
            if p == start {
                if let firstMove, firstMove == d { break }
                if firstMove == nil { firstMove = d }
            }
            path.append(p)
            let before = dirs[(d + 7) % 8]
            let next = (x: p.x + dirs[d].0, y: p.y + dirs[d].1)
            let toBack = (p.x + before.0 - next.x, p.y + before.1 - next.y)
            back = dirs.firstIndex { $0 == toBack } ?? 4
            p = next
        }
        return path
    }

    /// The outline as `count` points evenly spaced along it, in picture fractions; empty when
    /// there's no blob worth tracing.
    public func outline(points count: Int = BodyKit.defaultPoints) -> [BodyXY] {
        let path = boundary().map { BodyXY((Double($0.x) + 0.5) / Double(width), (Double($0.y) + 0.5) / Double(height)) }
        return path.count < 3 ? [] : resample(path, count)
    }
}

/// `count` points evenly spaced along a closed path.
public func resample(_ path: [BodyXY], _ count: Int) -> [BodyXY] {
    guard path.count > 1, count > 0 else { return path }
    var lengths: [Double] = []
    for i in path.indices {
        let a = path[i], b = path[(i + 1) % path.count]
        lengths.append(((b.x - a.x) * (b.x - a.x) + (b.y - a.y) * (b.y - a.y)).squareRoot())
    }
    let total = lengths.reduce(0, +)
    guard total > 0 else { return [path[0]] }
    var out: [BodyXY] = []
    var i = 0
    var walked = 0.0
    for k in 0..<count {
        let target = total * Double(k) / Double(count)
        while i < path.count - 1, walked + lengths[i] < target {
            walked += lengths[i]
            i += 1
        }
        let a = path[i], b = path[(i + 1) % path.count]
        let f = lengths[i] > 0 ? (target - walked) / lengths[i] : 0
        out.append(BodyXY(a.x + (b.x - a.x) * f, a.y + (b.y - a.y) * f))
    }
    return out
}

// MARK: - Degrading, stats and the stream

/// What tracking gives up as the phone heats (`ProcessInfo.thermalState`); the same table as
/// `events.body.degrade` in v1.json. The level rises at once and falls one step only after the
/// state has stayed lower for `recoverSeconds`.
public struct BodyDegrade: Equatable, Sendable {
    public struct Step: Equatable, Sendable {
        public let thermal: String
        public let level: Int
        public let maxHz: Int
        /// The outline goes with every n-th processed frame; 0: never.
        public let outlineEvery: Int
    }

    public static let table: [Step] = [
        Step(thermal: "nominal", level: 0, maxHz: 30, outlineEvery: 1),
        Step(thermal: "fair", level: 1, maxHz: 30, outlineEvery: 2),
        Step(thermal: "serious", level: 2, maxHz: 30, outlineEvery: 0),
        Step(thermal: "critical", level: 3, maxHz: 15, outlineEvery: 0),
    ]
    public static let recoverSeconds = 30.0

    public private(set) var level = 0
    private var lowerSince: Double?

    public init() {}

    /// Feed the thermal state (`nominal`, `fair`, `serious`, `critical`) at `now` seconds.
    @discardableResult
    public mutating func update(_ thermal: String, now: Double) -> Int {
        let target = Self.table.first { $0.thermal == thermal }?.level ?? 0
        if target >= level {
            level = target
            lowerSince = nil
        } else if let since = lowerSince {
            if now - since >= Self.recoverSeconds {
                level -= 1
                lowerSince = target < level ? now : nil
            }
        } else {
            lowerSince = now
        }
        return level
    }

    public func hz(asked: Int) -> Int { min(asked, Self.table[level].maxHz) }
    public var outlineEvery: Int { Self.table[level].outlineEvery }
}

/// Nearest-rank percentile: a value that was really measured. Nil for no values.
public func percentile(_ values: [Double], _ p: Double) -> Double? {
    guard !values.isEmpty else { return nil }
    let sorted = values.sorted()
    let rank = Int((p / 100 * Double(sorted.count)).rounded(.up))
    return sorted[max(0, min(sorted.count - 1, rank - 1))]
}

/// The rolling numbers behind `stats`: frames over the last second, latency over the last five,
/// drops since the start.
public struct BodyStats: Sendable {
    public enum Drop: String, CaseIterable, Sendable {
        case late, outOfBuffers, discontinuity, other, failed
    }

    private var delivered: [Double] = [] // every frame the camera handed over, processed or skipped
    private var processed: [(t: Double, tracked: Bool)] = []
    private var cameraDrops: [Double] = []
    private var handed: [(t: Double, ms: Double)] = []
    private var vision: [(t: Double, ms: Double)] = []
    public private(set) var drops: [Drop: Int] = [:]

    public init() {}

    /// The camera delivered a frame at `now` (seconds).
    public mutating func delivered(now: Double) {
        delivered.append(now)
        trim(now)
    }

    /// Vision answered for it in `visionMs`.
    public mutating func processed(now: Double, visionMs: Double, tracked: Bool) {
        processed.append((now, tracked))
        vision.append((now, visionMs))
        trim(now)
    }

    /// A frame went to the page `ms` after its capture.
    public mutating func handed(now: Double, ms: Double) {
        handed.append((now, ms))
        trim(now)
    }

    /// The camera dropped a frame (`late`, `outOfBuffers`, `discontinuity`, `other`): it was
    /// captured but never delivered.
    public mutating func dropped(_ reason: Drop, now: Double) {
        drops[reason, default: 0] += 1
        if reason != .failed { cameraDrops.append(now) }
        trim(now)
    }

    /// Vision failed on a delivered frame (already counted as captured).
    public mutating func failed(now: Double) {
        dropped(.failed, now: now)
    }

    private mutating func trim(_ now: Double) {
        delivered.removeAll { now - $0 > 1 }
        processed.removeAll { now - $0.t > 1 }
        cameraDrops.removeAll { now - $0 > 1 }
        handed.removeAll { now - $0.t > 5 }
        vision.removeAll { now - $0.t > 5 }
    }

    /// The protocol's `stats` (`events.body.statsKeys` only).
    public mutating func json(now: Double, state: String, hz: Int, level: Int, thermal: String, outline: Bool) -> String {
        trim(now)
        func pair(_ values: [Double]) -> String {
            let f = { (v: Double?) in v.map { BodyJSON.fixed($0, 1) } ?? "null" }
            return "{\"p50\":\(f(percentile(values, 50))),\"p95\":\(f(percentile(values, 95)))}"
        }
        let drops = Drop.allCases.map { "\"\($0.rawValue)\":\(self.drops[$0] ?? 0)" }.joined(separator: ",")
        let parts = [
            "\"state\":\(BodyJSON.string(state))",
            "\"hz\":\(hz)",
            "\"level\":\(level)",
            "\"thermal\":\(BodyJSON.string(thermal))",
            "\"outline\":\(outline)",
            "\"captured\":\(delivered.count + cameraDrops.count)",
            "\"processed\":\(processed.count)",
            "\"tracked\":\(processed.filter(\.tracked).count)",
            "\"drops\":{\(drops)}",
            "\"latency\":\(pair(handed.map(\.ms)))",
            "\"vision\":\(pair(vision.map(\.ms)))",
        ]
        return "{" + parts.joined(separator: ",") + "}"
    }
}

/// One page's body stream: rate and outline decisions per camera frame, the frames waiting for the
/// next display tick, the stats and the degrade level. The app calls it from one place at a time.
public struct BodyStream: Sendable {
    public let start: BodyKit.Start
    public private(set) var degrade = BodyDegrade()
    public private(set) var thermal = "nominal"
    public var state = "running"
    private var stats = BodyStats()
    private var pending: [BodyFrame] = []
    private var end: (code: String, message: String)?
    private var t0: Double?
    private var nextDue: Double?
    private var processedCount = 0
    private var nextStats: Double?

    public init(_ start: BodyKit.Start) {
        self.start = start
    }

    /// The rate now: what the page asked, or less when hot.
    public var hz: Int { degrade.hz(asked: start.hz) }

    /// Is the outline being sent now?
    public var outlineOn: Bool { start.outline && degrade.outlineEvery > 0 }

    /// The camera delivered a frame captured at `captured`: run Vision on it? Skipped frames (over
    /// the rate) aren't drops. With `outline`, also trace the mask for this one.
    public mutating func take(captured: Double, now: Double) -> (process: Bool, outline: Bool) {
        if t0 == nil { t0 = captured }
        stats.delivered(now: now)
        // On a timetable at the current rate, with 40% of a period's slack: a 30/s camera keeps every
        // frame at 30/s despite jitter, and every other one at 15/s.
        let period = 1 / Double(hz)
        if let due = nextDue {
            if captured < due - 0.4 * period { return (false, false) }
            nextDue = captured > due + period ? captured + period : due + period // fell behind: start again
        } else {
            nextDue = captured + period
        }
        processedCount += 1
        let every = start.outline ? degrade.outlineEvery : 0
        return (true, every > 0 && (processedCount - 1) % every == 0)
    }

    /// Vision's answer for a frame captured at `captured` (bodies, the mask's outline if traced).
    public mutating func add(captured: Double, now: Double, visionMs: Double, bodies: [TrackedBody], outline: [BodyXY]?) {
        let body = TrackedBody.biggest(bodies, threshold: start.minConfidence)
        stats.processed(now: now, visionMs: visionMs, tracked: body?.tracked(start.mode, threshold: start.minConfidence) ?? false)
        pending.append(BodyFrame(t: captured - (t0 ?? captured), captured: captured, people: bodies.count, body: body, outline: outline))
        if pending.count > BodyKit.maxFramesPerBatch { pending.removeFirst(pending.count - BodyKit.maxFramesPerBatch) }
    }

    public mutating func dropped(_ reason: BodyStats.Drop, now: Double) {
        stats.dropped(reason, now: now)
    }

    public mutating func failed(now: Double) {
        stats.failed(now: now)
    }

    /// The phone's thermal state changed (or check it again: the level falls only with time).
    public mutating func thermal(_ state: String, now: Double) {
        thermal = state
        degrade.update(state, now: now)
    }

    /// Send stats on the next flush (e.g. the state changed).
    public mutating func statsSoon() {
        nextStats = nil
    }

    /// The stream ended (Stop, a failure): the next flush says so, and nothing comes after it.
    public mutating func finish(_ code: BridgeErrorCode, _ message: String) {
        if end == nil { end = (code.rawValue, message) }
    }

    public var ended: Bool { end != nil }

    /// Once per display frame: the batch for the page (`events.body`), or nil when there's nothing
    /// to say. `now` is on the same clock as the frames' capture times.
    public mutating func flush(now: Double) -> String? {
        degrade.update(thermal, now: now)
        var parts: [String] = []
        if !pending.isEmpty {
            let frames = pending.map { f -> String in
                let ms = (now - f.captured) * 1000
                stats.handed(now: now, ms: ms)
                return f.json(minConfidence: start.minConfidence, ms: ms)
            }
            pending.removeAll(keepingCapacity: true)
            parts.append("\"frames\":[" + frames.joined(separator: ",") + "]")
        }
        if nextStats.map({ now >= $0 }) ?? true {
            nextStats = (nextStats.map { max($0, now - 1) } ?? now) + 1
            parts.append("\"stats\":" + stats.json(now: now, state: state, hz: hz, level: degrade.level, thermal: thermal, outline: outlineOn))
        }
        if let end {
            parts.append("\"end\":{\"code\":\(BodyJSON.string(end.code)),\"message\":\(BodyJSON.string(end.message))}")
        }
        return parts.isEmpty ? nil : "{" + parts.joined(separator: ",") + "}"
    }
}
