import Foundation

/// Nearest-rank percentile: a value that was really measured. Nil for no values.
public func percentile(_ values: [Double], _ p: Double) -> Double? {
    guard !values.isEmpty else { return nil }
    let sorted = values.sorted()
    let rank = Int((p / 100 * Double(sorted.count)).rounded(.up))
    return sorted[max(0, min(sorted.count - 1, rank - 1))]
}

public enum Work: String, CaseIterable, Sendable {
    case pose, outline, both

    public var pose: Bool { self != .outline }
    public var outline: Bool { self != .pose }
    public var label: String { self == .both ? "pose + outline" : "\(rawValue) only" }
}

/// What a run was, for the report.
public struct RunSpec: Equatable, Sendable {
    public var work: Work
    public var camera: String
    public var framing: Framing
    public var condition: String
    public var quality: String
    public var seconds: Double

    public init(work: Work, camera: String, framing: Framing, condition: String, quality: String, seconds: Double) {
        self.work = work
        self.camera = camera
        self.framing = framing
        self.condition = condition
        self.quality = quality
        self.seconds = seconds
    }

    public var label: String {
        "\(work.label), \(camera), \(framing.rawValue) body, \(condition)" + (work.outline ? ", \(quality) mask" : "")
    }
}

public enum Drop: String, CaseIterable, Sendable {
    case late, outOfBuffers = "out of buffers", discontinuity, other
}

/// One frame that was processed.
public struct FrameSample: Sendable {
    /// Seconds from the start of the run to the frame's capture.
    public var t: Double
    /// Capture to result in hand, in ms.
    public var latencyMs: Double
    /// The Vision requests alone, in ms.
    public var visionMs: Double
    public var people: Int
    public var body: TrackedBody?
    /// Nil when the outline didn't run.
    public var coverage: Double?
    public var outlinePoints: Int

    public init(t: Double, latencyMs: Double, visionMs: Double, people: Int = 0, body: TrackedBody? = nil, coverage: Double? = nil, outlinePoints: Int = 0) {
        self.t = t
        self.latencyMs = latencyMs
        self.visionMs = visionMs
        self.people = people
        self.body = body
        self.coverage = coverage
        self.outlinePoints = outlinePoints
    }

    public func poseTracked(_ framing: Framing) -> Bool {
        guard let body else { return false }
        return framing.required.filter { body.point($0) != nil }.count >= framing.needed
    }

    /// An outline that is at least 1% of the picture.
    public var outlineTracked: Bool { (coverage ?? 0) >= 0.01 && outlinePoints > 0 }

    public func tracked(_ spec: RunSpec) -> Bool {
        (!spec.work.pose || poseTracked(spec.framing)) && (!spec.work.outline || outlineTracked)
    }
}

/// Counts one run's frames, and turns them into numbers and text.
public struct RunRecorder: Sendable {
    public let spec: RunSpec
    private struct Row: Sendable {
        var t: Double
        var latencyMs: Double
        var visionMs: Double
        var people: Int
        var seen: Int
        var tracked: Bool
        var allRequired: Bool
    }

    private var rows: [Row] = []
    private var drops: [Drop: Int] = [:]
    private var dropTimes: [Double] = []
    private var failures = 0
    private var jointSeen: [Joint: Int] = [:]
    private var coverageSum = 0.0
    private var lastCentre: (t: Double, point: Point)?
    private var jumps = 0
    public private(set) var thermal: [(t: Double, state: String)] = []
    public var facts: [String] = []

    public init(_ spec: RunSpec) {
        self.spec = spec
    }

    public mutating func add(_ s: FrameSample) {
        guard s.t >= 0 else { return }
        let required = spec.framing.required
        rows.append(Row(
            t: s.t, latencyMs: s.latencyMs, visionMs: s.visionMs, people: s.people, seen: s.body?.seenCount ?? 0,
            tracked: s.tracked(spec), allRequired: s.body.map { b in required.allSatisfy { b.point($0) != nil } } ?? false
        ))
        for joint in Joint.allCases where s.body?.point(joint) != nil { jointSeen[joint, default: 0] += 1 }
        coverageSum += s.coverage ?? 0
        if let c = s.body?.centre {
            if let last = lastCentre, s.t - last.t < 0.25, hypot(c.x - last.point.x, c.y - last.point.y) > 0.2 { jumps += 1 }
            lastCentre = (s.t, c)
        }
    }

    public mutating func drop(_ reason: Drop, t: Double) {
        guard t >= 0 else { return }
        drops[reason, default: 0] += 1
        dropTimes.append(t)
    }

    /// Vision threw on a frame that was delivered.
    public mutating func fail(t: Double) {
        guard t >= 0 else { return }
        failures += 1
        dropTimes.append(t)
    }

    /// Keeps the first state and every change.
    public mutating func thermal(_ state: String, t: Double) {
        if thermal.last?.state != state { thermal.append((max(0, t), state)) }
    }

    /// The run so far, as numbers. `seconds` is how long it really lasted.
    public func summary(seconds: Double) -> RunSummary {
        let n = Double(rows.count)
        let s = max(seconds, 0.001)
        let dropped = drops.values.reduce(0, +)
        let latency = rows.map(\.latencyMs)
        let vision = rows.map(\.visionMs)
        func share(_ count: Int) -> Double { n > 0 ? Double(count) / n : 0 }
        let order = ["nominal", "fair", "serious", "critical"]
        return RunSummary(
            spec: spec, seconds: seconds, frames: rows.count, captureRate: (n + Double(dropped + failures)) / s,
            processedRate: n / s, trackedRate: Double(rows.filter(\.tracked).count) / s, drops: drops, failures: failures,
            latencyP50: percentile(latency, 50), latencyP95: percentile(latency, 95),
            visionP50: percentile(vision, 50), visionP95: percentile(vision, 95),
            meanJoints: n > 0 ? Double(rows.map(\.seen).reduce(0, +)) / n : 0,
            allRequiredShare: share(rows.filter(\.allRequired).count),
            jointShare: jointSeen.mapValues { share($0) },
            severalShare: share(rows.filter { $0.people > 1 }.count), noneShare: share(rows.filter { $0.people == 0 }.count),
            maxPeople: rows.map(\.people).max() ?? 0, jumps: jumps,
            meanCoverage: n > 0 ? coverageSum / n : 0, thermal: thermal,
            worstThermal: thermal.map(\.state).max { (order.firstIndex(of: $0) ?? -1) < (order.firstIndex(of: $1) ?? -1) } ?? "unknown",
            windows: windows(seconds: seconds), facts: facts
        )
    }

    /// The run cut into minutes. A last piece under 30 s is dropped; a run that short has none.
    private func windows(seconds: Double) -> [RunSummary.Window] {
        guard seconds >= 90 else { return [] }
        var out: [RunSummary.Window] = []
        var from = 0.0
        while seconds - from >= 30 {
            let to = min(from + 60, seconds)
            let inside = rows.filter { $0.t >= from && $0.t < to }
            let lost = dropTimes.filter { $0 >= from && $0 < to }.count
            out.append(.init(
                from: from, to: to, capture: Double(inside.count + lost) / (to - from), tracked: Double(inside.filter(\.tracked).count) / (to - from),
                p50: percentile(inside.map(\.latencyMs), 50), p95: percentile(inside.map(\.latencyMs), 95),
                thermal: thermal.last { $0.t < to }?.state ?? "unknown"
            ))
            from += 60
        }
        return out
    }
}

public struct RunSummary: Sendable {
    public struct Window: Sendable {
        public var from: Double
        public var to: Double
        public var capture: Double
        public var tracked: Double
        public var p50: Double?
        public var p95: Double?
        public var thermal: String
    }

    public var spec: RunSpec
    public var seconds: Double
    public var frames: Int
    public var captureRate: Double
    public var processedRate: Double
    public var trackedRate: Double
    public var drops: [Drop: Int]
    public var failures: Int
    public var latencyP50: Double?
    public var latencyP95: Double?
    public var visionP50: Double?
    public var visionP95: Double?
    public var meanJoints: Double
    public var allRequiredShare: Double
    public var jointShare: [Joint: Double]
    public var severalShare: Double
    public var noneShare: Double
    public var maxPeople: Int
    public var jumps: Int
    public var meanCoverage: Double
    public var thermal: [(t: Double, state: String)]
    public var worstThermal: String
    public var windows: [Window]
    public var facts: [String]

    public static let header = """
    | Run | s | Capture/s | Processed/s | Tracked/s | Dropped (late / no buffer / gap / other / failed) | Latency p50 / p95 ms | Vision p50 / p95 ms | Joints of 19 | All required | Thermal start / worst / end |
    | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
    """

    static func f(_ v: Double?) -> String { v.map { String(format: "%.1f", $0) } ?? "-" }
    static func pct(_ v: Double) -> String { String(format: "%.0f%%", v * 100) }

    /// One row of the Markdown table. `note` marks a run that was cut short.
    public func row(note: String = "") -> String {
        let f = RunSummary.f, pose = spec.work.pose
        let d = Drop.allCases.map { String(drops[$0] ?? 0) } + [String(failures)]
        let cells = [
            spec.label + (note.isEmpty ? "" : " (\(note))"), f(seconds), f(captureRate), f(processedRate), f(trackedRate),
            d.joined(separator: " / "), "\(f(latencyP50)) / \(f(latencyP95))", "\(f(visionP50)) / \(f(visionP95))",
            pose ? f(meanJoints) : "-", pose ? RunSummary.pct(allRequiredShare) : "-",
            "\(thermal.first?.state ?? "unknown") / \(worstThermal) / \(thermal.last?.state ?? "unknown")",
        ]
        return "| " + cells.joined(separator: " | ") + " |"
    }

    public func details() -> String {
        let f = RunSummary.f, pct = RunSummary.pct
        var lines = ["Run: \(spec.label), \(f(seconds)) s, \(frames) frames"]
        if spec.work.pose {
            lines.append("people: none in \(pct(noneShare)) of frames, several in \(pct(severalShare)), most \(maxPeople); target jumps \(jumps)")
            lines.append("joints seen: " + Joint.allCases.map { "\($0.rawValue) \(pct(jointShare[$0] ?? 0))" }.joined(separator: ", "))
        }
        if spec.work.outline { lines.append("outline: person covers \(pct(meanCoverage)) of the picture on average") }
        lines.append("thermal: " + thermal.map { "\(Int($0.t)) s \($0.state)" }.joined(separator: ", "))
        for w in windows {
            lines.append("\(Int(w.from))-\(Int(w.to)) s: capture \(f(w.capture))/s, tracked \(f(w.tracked))/s, latency p50 \(f(w.p50)) p95 \(f(w.p95)) ms, \(w.thermal)")
        }
        return (lines + facts).joined(separator: "\n")
    }
}

/// Everything the owner pastes on the issue.
public func report(device: String, system: String, app: String, runs: [(row: String, details: String)]) -> String {
    """
    Body tracking spike (stacks#179 Phase 0)
    Phone: \(device). iOS: \(system). Spike: \(app). Joint threshold \(TrackedBody.threshold); a tracked pose needs three quarters of its joints.

    \(RunSummary.header)
    \(runs.map(\.row).joined(separator: "\n"))

    \(runs.map(\.details).joined(separator: "\n\n"))
    """
}
