import Foundation

/// The Bluetooth game link's wire (#177, docs/specs/177-bluetooth-controllers.md), the same format as
/// packages/native/src/ble-wire.ts; both test against native/protocol/ble-v1.json.
///
/// One frame per notification (`up`, phone → desktop) or write without response (`down`):
///
///     byte 0     flags: bits 0-1 channel (0 control, 1 state, 2 event), bit 2 FIRST, bit 3 LAST, bits 4-7 version 0
///     bytes 1-2  message seq, u16 little-endian, per channel and direction
///     bytes 3..  a slice of the message's UTF-8 JSON
public enum BleWire {
    public static let service = "00239a39-136a-4471-a570-af41429ff6f4"
    /// Read: `{ v, app, mtu, code }` (JSON).
    public static let info = "8b463b1a-bdd2-41e2-8ba4-f1aeba57c5af"
    /// Notify: phone → desktop frames.
    public static let up = "8f87e564-6988-4d15-82ce-d1989a9230ad"
    /// Write without response: desktop → phone frames.
    public static let down = "31fb315d-f3ce-4fed-b02e-fa33e2b16386"

    public static let wireVersion: UInt8 = 0
    public static let infoVersion = 1
    public static let headerBytes = 3
    public static let minFrameBytes = 64
    public static let maxFrameBytes = 512
    public static let keepaliveMs = 1000.0
    public static let silenceMs = 3000.0
    public static let maxQueuedBytes = 64 * 1024
    /// The longest message a reader takes, in UTF-8 bytes (longer ones are skipped, not fatal).
    public static let maxMessageBytes = 48_000

    static let first: UInt8 = 0b0100
    static let last: UInt8 = 0b1000

    /// `DQ` and a 4-character room code: `^DQ[A-Z0-9]{4}$`.
    public static func isName(_ name: String) -> Bool {
        let chars = Array(name.utf8)
        guard chars.count == 6, chars[0] == UInt8(ascii: "D"), chars[1] == UInt8(ascii: "Q") else { return false }
        return chars[2...].allSatisfy { (UInt8(ascii: "A")...UInt8(ascii: "Z")).contains($0) || (UInt8(ascii: "0")...UInt8(ascii: "9")).contains($0) }
    }

    /// A frame size within the link's limits.
    public static func clampFrameBytes(_ n: Int) -> Int {
        max(minFrameBytes, min(maxFrameBytes, n))
    }

    /// Split one message into frames of at most `frameBytes` (header included).
    public static func encodeFrames(_ ch: BleChannel, seq: Int, text: String, frameBytes: Int) -> [[UInt8]] {
        let room = frameBytes - headerBytes
        precondition(room > 0, "A frame of \(frameBytes) bytes has no room for data")
        let body = Array(text.utf8)
        var frames: [[UInt8]] = []
        var at = 0
        repeat {
            let end = min(body.count, at + room)
            var frame: [UInt8] = [
                ch.code | (at == 0 ? first : 0) | (at + room >= body.count ? last : 0) | (wireVersion << 4),
                UInt8(seq & 0xff),
                UInt8((seq >> 8) & 0xff),
            ]
            frame.append(contentsOf: body[at..<end])
            frames.append(frame)
            at += room
        } while at < body.count
        return frames
    }

    public struct Header: Equatable {
        public let ch: BleChannel
        public let first: Bool
        public let last: Bool
        public let seq: Int
    }

    /// A frame's header, or nil for something that isn't one.
    public static func readHeader(_ frame: [UInt8]) -> Header? {
        guard frame.count >= headerBytes, frame.count <= maxFrameBytes else { return nil }
        let flags = frame[0]
        guard flags >> 4 == wireVersion, let ch = BleChannel(code: flags & 0b11) else { return nil }
        return Header(ch: ch, first: flags & first != 0, last: flags & last != 0, seq: Int(frame[1]) | Int(frame[2]) << 8)
    }

    /// What a phone already serving one desktop says to a second one that subscribes: the first
    /// (and only) control message of that connection, `{"refused":"busy"}`. The screen takes it as
    /// final and doesn't reconnect.
    public static func busyFrames(frameBytes: Int) -> [[UInt8]] {
        encodeFrames(.control, seq: 0, text: #"{"refused":"busy"}"#, frameBytes: clampFrameBytes(frameBytes))
    }

    /// A control message as an object, or nil.
    public static func readControl(_ text: String) -> [String: JSONValue]? {
        guard let data = text.data(using: .utf8), case .object(let o)? = try? JSONDecoder().decode(JSONValue.self, from: data) else { return nil }
        return o
    }

    /// What the `info` characteristic says.
    public static func info(app: String, mtu: Int, code: String) -> [UInt8] {
        let o: JSONValue = .object(["v": .number(Double(infoVersion)), "app": .string(app), "mtu": .number(Double(mtu)), "code": .string(code)])
        return Array(json(o).utf8)
    }

    /// Compact JSON for a value: keys sorted, whole numbers without a decimal point (the same text on
    /// Apple platforms and Linux).
    public static func json(_ v: JSONValue) -> String {
        switch v {
        case .null: return "null"
        case .bool(let b): return b ? "true" : "false"
        case .number(let n):
            if n.rounded() == n && abs(n) < 1e15 { return String(Int64(n)) }
            return n.isFinite ? "\(n)" : "null"
        case .string(let s): return quote(s)
        case .array(let a): return "[" + a.map(json).joined(separator: ",") + "]"
        case .object(let o): return "{" + o.keys.sorted().map { quote($0) + ":" + json(o[$0]!) }.joined(separator: ",") + "}"
        }
    }

    static func quote(_ s: String) -> String {
        var out = "\""
        for u in s.unicodeScalars {
            switch u {
            case "\"": out += "\\\""
            case "\\": out += "\\\\"
            case "\n": out += "\\n"
            case "\r": out += "\\r"
            case "\t": out += "\\t"
            default:
                if u.value < 0x20 {
                    let h = String(u.value, radix: 16)
                    out += "\\u" + String(repeating: "0", count: 4 - h.count) + h
                } else {
                    out.unicodeScalars.append(u)
                }
            }
        }
        return out + "\""
    }
}

public enum BleChannel: String, CaseIterable {
    case control, state, event

    var code: UInt8 {
        switch self {
        case .control: return 0
        case .state: return 1
        case .event: return 2
        }
    }

    init?(code: UInt8) {
        switch code {
        case 0: self = .control
        case 1: self = .state
        case 2: self = .event
        default: return nil
        }
    }
}

/// Puts frames back together, one buffer per channel. A FIRST frame of a newer state message throws
/// away a half-built one (newest wins); control and event messages must come with consecutive
/// sequence numbers from 0, or the link is broken (and stays broken). A message over
/// `maxMessageBytes` is reported (`onOversize`) and skipped: on control and event the rest of its
/// frames are read past, so later messages keep their order.
public final class BleFrameReader {
    private struct Building {
        var seq: Int
        var bytes: [UInt8]
        /// Over the limit: its frames are read past until LAST.
        var skipping = false
    }

    private var partial: [BleChannel: Building] = [:]
    private var expect: [BleChannel: Int] = [.control: 0, .event: 0]
    private(set) public var broken = false
    private let maxMessageBytes: Int
    private let onMessage: (BleChannel, String) -> Void
    private let onBroken: (String) -> Void
    private let onOversize: (BleChannel, Int) -> Void

    public init(
        maxMessageBytes: Int = BleWire.maxMessageBytes,
        onMessage: @escaping (BleChannel, String) -> Void,
        onBroken: @escaping (String) -> Void,
        onOversize: @escaping (BleChannel, Int) -> Void = { _, _ in }
    ) {
        self.maxMessageBytes = maxMessageBytes
        self.onMessage = onMessage
        self.onBroken = onBroken
        self.onOversize = onOversize
    }

    public func push(_ frame: [UInt8]) {
        if broken { return }
        guard let h = BleWire.readHeader(frame) else { return fail("not a frame") }
        let data = frame[BleWire.headerBytes...]
        var p = partial[h.ch]
        if h.ch != .state {
            let name = h.ch.rawValue
            if h.first {
                if let p { return fail("\(name) message \(p.seq) cut short") }
                if h.seq != expect[h.ch] { return fail("\(name) message \(expect[h.ch] ?? 0) missing") }
                p = Building(seq: h.seq, bytes: [])
            } else if p == nil || p!.seq != h.seq {
                return fail("\(name) frame out of place")
            }
        } else if h.first {
            p = Building(seq: h.seq, bytes: [])
        } else if p == nil || p!.seq != h.seq {
            return // the rest of a state message we gave up on
        }
        guard var building = p else { return }
        if !building.skipping {
            building.bytes.append(contentsOf: data)
            if building.bytes.count > maxMessageBytes {
                onOversize(h.ch, building.bytes.count)
                if h.ch == .state {
                    partial[h.ch] = nil
                    return
                }
                building.skipping = true
                building.bytes = []
            }
        }
        if !h.last {
            partial[h.ch] = building
            return
        }
        partial[h.ch] = nil
        if h.ch != .state { expect[h.ch] = (h.seq + 1) & 0xffff }
        if building.skipping { return }
        guard let text = String(bytes: building.bytes, encoding: .utf8) else {
            if h.ch == .state { return }
            return fail("\(h.ch.rawValue) message is not text")
        }
        onMessage(h.ch, text)
    }

    private func fail(_ reason: String) {
        broken = true
        onBroken(reason)
    }
}

/// The paced sender. Messages go in whole; `next()` hands out one frame at a time, when the radio has
/// room. Control frames go first, then events, then state. A state message that hasn't started is
/// replaced by a newer one (counted in `dropped`); once started it is finished.
public final class BleOutbox {
    private struct Queued {
        var frames: [[UInt8]]
        var next = 0
        var bytes: Int
    }

    private var seq: [BleChannel: Int] = [.control: 0, .state: 0, .event: 0]
    private var ordered: [BleChannel: [Queued]] = [.control: [], .event: []]
    private var state: Queued?
    private var waitingState: String?
    private var queuedBytes = 0
    public private(set) var frameBytes: Int
    /// State messages replaced before they were sent.
    public private(set) var dropped = 0
    public private(set) var sentFrames = 0
    public private(set) var sentBytes = 0

    public init(frameBytes: Int) {
        self.frameBytes = BleWire.clampFrameBytes(frameBytes)
    }

    /// The largest frame the link takes now; applies to messages queued after this.
    public func setFrameBytes(_ n: Int) {
        frameBytes = BleWire.clampFrameBytes(n)
    }

    /// Queue a control or event message (never dropped). False when the queue is over 64 KB.
    @discardableResult
    public func push(_ ch: BleChannel, _ text: String) -> Bool {
        precondition(ch != .state, "state goes through setState")
        let frames = BleWire.encodeFrames(ch, seq: seq[ch]!, text: text, frameBytes: frameBytes)
        let bytes = frames.reduce(0) { $0 + $1.count }
        if queuedBytes + bytes > BleWire.maxQueuedBytes { return false }
        seq[ch] = (seq[ch]! + 1) & 0xffff
        ordered[ch]!.append(Queued(frames: frames, bytes: bytes))
        queuedBytes += bytes
        return true
    }

    /// Offer a state message: it replaces one that is waiting and hasn't started.
    public func setState(_ text: String) {
        if waitingState != nil { dropped += 1 }
        waitingState = text
    }

    public var pending: Bool {
        !ordered[.control]!.isEmpty || !ordered[.event]!.isEmpty || state != nil || waitingState != nil
    }

    /// The next frame to send, or nil when there is nothing.
    public func next() -> [UInt8]? {
        for ch in [BleChannel.control, .event] {
            guard var q = ordered[ch]!.first else { continue }
            let frame = q.frames[q.next]
            q.next += 1
            if q.next >= q.frames.count {
                ordered[ch]!.removeFirst()
                queuedBytes -= q.bytes
            } else {
                ordered[ch]![0] = q
            }
            return count(frame)
        }
        if state == nil, let text = waitingState {
            state = Queued(frames: BleWire.encodeFrames(.state, seq: seq[.state]!, text: text, frameBytes: frameBytes), bytes: 0)
            seq[.state] = (seq[.state]! + 1) & 0xffff
            waitingState = nil
        }
        guard var s = state else { return nil }
        let frame = s.frames[s.next]
        s.next += 1
        state = s.next >= s.frames.count ? nil : s
        return count(frame)
    }

    private func count(_ frame: [UInt8]) -> [UInt8] {
        sentFrames += 1
        sentBytes += frame.count
        return frame
    }

    /// Forget everything queued (a new connection starts its sequence numbers again from 0).
    public func reset() {
        seq = [.control: 0, .state: 0, .event: 0]
        ordered = [.control: [], .event: []]
        state = nil
        waitingState = nil
        queuedBytes = 0
    }
}
