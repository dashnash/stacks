import Foundation

/// `ble.*` arguments (native/protocol/v1.json; #177).
public enum BleKit {
    /// `ble.serve`'s `name`: `DQ` and a room code.
    public static func serveName(_ args: [String: JSONValue]) throws -> String {
        guard let name = args["name"]?.stringValue, BleWire.isName(name) else {
            throw BridgeError(.failed, "\"name\" must be DQ and a 4-character room code (e.g. DQK7RM)")
        }
        return name
    }

    /// `ble.serve`'s optional `channel` (`^ble-[a-z0-9-]{1,32}$`): the page picks it and listens
    /// before calling, so a desktop that connects before the reply isn't missed. Nil when absent or
    /// not of that form (the app then names one).
    public static func serveChannel(_ args: [String: JSONValue]) -> String? {
        guard let c = args["channel"]?.stringValue, c.hasPrefix("ble-") else { return nil }
        let rest = c.utf8.dropFirst(4)
        guard (1...32).contains(rest.count) else { return nil }
        let ok = rest.allSatisfy { (UInt8(ascii: "a")...UInt8(ascii: "z")).contains($0) || (UInt8(ascii: "0")...UInt8(ascii: "9")).contains($0) || $0 == UInt8(ascii: "-") }
        return ok ? c : nil
    }

    /// `ble.send`'s `channel`, `ch` and `data`.
    public static func send(_ args: [String: JSONValue]) throws -> (channel: String, ch: BleChannel, data: String) {
        let channel = try GameKit.channel(args)
        guard let raw = args["ch"]?.stringValue, let ch = BleChannel(rawValue: raw) else {
            throw BridgeError(.failed, "\"ch\" must be control, state or event")
        }
        guard let data = args["data"]?.stringValue else { throw BridgeError(.failed, "\"data\" is required") }
        return (channel, ch, data)
    }
}

/// One served game link, without the radio: what `BleServer` (CoreBluetooth) does with frames,
/// timers and the page, mirroring the JS `fakeBle` in packages/native/src/ble.ts. The server tells
/// it what the radio did; it says what to send and what the page should hear.
///
/// Times are milliseconds on any monotonic clock.
public final class BleSession {
    public let name: String
    public let appVersion: String
    public private(set) var connected = false
    public private(set) var paused = false
    public private(set) var frameBytes: Int
    public let outbox: BleOutbox
    private var reader: BleFrameReader?
    private var lastSent = 0.0
    private var lastHeard = 0.0
    private var lastStats = 0.0
    private var received = (frames: 0, bytes: 0)
    /// Events for the page since the last batch (held while paused, minus stale states and stats).
    private var events: [JSONValue] = []
    /// Set when the link should end (the server stops talking to that central): the reason.
    public private(set) var dropRequested: String?

    public init(name: String, appVersion: String, frameBytes: Int = 182) {
        self.name = name
        self.appVersion = appVersion
        self.frameBytes = BleWire.clampFrameBytes(frameBytes)
        outbox = BleOutbox(frameBytes: frameBytes)
    }

    /// The room code in the name (`DQK7RM` → `K7RM`).
    public var code: String { String(name.dropFirst(2)) }

    /// What the `info` characteristic answers: `mtu` 0 until a central has subscribed.
    public func info(subscribedMtu: Int?) -> [UInt8] {
        BleWire.info(app: appVersion, mtu: subscribedMtu.map(BleWire.clampFrameBytes) ?? 0, code: code)
    }

    // MARK: What the radio did

    /// The radio's state changed (CBManagerState by name).
    public func radio(_ state: String) {
        if state != "poweredOn" && connected { disconnected("bluetooth off") }
        emit(.object(["type": .string("state"), "state": .string(state)]))
    }

    /// A desktop subscribed to `up`: frames flow, `frameBytes` at most each.
    public func subscribed(frameBytes: Int, now: Double) {
        if connected { disconnected("closed") }
        self.frameBytes = BleWire.clampFrameBytes(frameBytes)
        outbox.reset()
        outbox.setFrameBytes(self.frameBytes)
        connected = true
        dropRequested = nil
        lastHeard = now
        lastSent = now
        lastStats = now
        received = (0, 0)
        reader = BleFrameReader(
            onMessage: { [weak self] ch, text in self?.message(ch, text) },
            onBroken: { [weak self] why in self?.drop("broken: \(why)") }
        )
        emit(.object(["type": .string("connected"), "mtu": .number(Double(self.frameBytes))]))
        // Back from the background before the desktop came back: it hears so first.
        if paused { outbox.push(.control, #"{"pause":true}"#) }
    }

    /// A frame written to `down`.
    public func frame(_ bytes: [UInt8], now: Double) {
        guard connected else { return }
        lastHeard = now
        received.frames += 1
        received.bytes += bytes.count
        reader?.push(bytes)
    }

    /// The desktop went (it unsubscribed or disconnected).
    public func disconnected(_ reason: String) {
        guard connected else { return }
        connected = false
        reader = nil
        outbox.reset()
        emit(.object(["type": .string("disconnected"), "reason": .string(reason)]))
    }

    /// The server ended the link itself (silence, broken, backed up): tell the page, stop talking.
    private func drop(_ reason: String) {
        guard connected else { return }
        dropRequested = reason
        disconnected(reason)
    }

    private func message(_ ch: BleChannel, _ text: String) {
        if ch == .control, let c = BleWire.readControl(text) {
            if c["k"] != nil { return }
            if c["bye"] != nil { return disconnected("closed") }
        }
        emit(.object(["type": .string("message"), "ch": .string(ch.rawValue), "data": .string(text)]))
    }

    // MARK: The page

    /// `ble.send`: false when no desktop is connected, while paused, or when the queue backed up
    /// (the link is then given up).
    public func send(_ ch: BleChannel, _ data: String) -> Bool {
        guard connected, !paused else { return false }
        if ch == .state {
            outbox.setState(data)
            return true
        }
        if outbox.push(ch, data) { return true }
        drop("backed up")
        return false
    }

    /// The next frame for `up`, if any (the server calls this while the radio has room).
    public func nextFrame(now: Double) -> [UInt8]? {
        guard connected, let f = outbox.next() else { return nil }
        lastSent = now
        return f
    }

    /// `ble.stop`: the goodbye frames to send before going: what is queued first (control frames
    /// would jump ahead of events), then `bye`.
    public func goodbye() -> [[UInt8]] {
        guard connected else { return [] }
        var frames: [[UInt8]] = []
        while let f = outbox.next() { frames.append(f) }
        outbox.push(.control, #"{"bye":true}"#)
        while let f = outbox.next() { frames.append(f) }
        disconnected("stopped")
        return frames
    }

    /// A few times a second: silence, keepalive, stats.
    public func tick(now: Double) {
        guard connected else { return }
        if now - lastHeard > BleWire.silenceMs { return drop("silent") }
        if now - lastSent >= BleWire.keepaliveMs && !outbox.pending { outbox.push(.control, #"{"k":1}"#) }
        if now - lastStats >= 1000 {
            lastStats = now
            emit(.object([
                "type": .string("stats"),
                "mtu": .number(Double(frameBytes)),
                "sentFrames": .number(Double(outbox.sentFrames)),
                "sentBytes": .number(Double(outbox.sentBytes)),
                "receivedFrames": .number(Double(received.frames)),
                "receivedBytes": .number(Double(received.bytes)),
                "dropped": .number(Double(outbox.dropped)),
            ]))
        }
    }

    /// The app went to the background: the page stops, so the desktop is told and the page's
    /// events wait (stale states and stats are left out).
    public func pause() {
        guard !paused else { return }
        paused = true
        if connected { outbox.push(.control, #"{"pause":true}"#) }
    }

    public func unpause() {
        guard paused else { return }
        paused = false
        if connected { outbox.push(.control, #"{"pause":false}"#) }
    }

    // MARK: Events for the page

    private func emit(_ e: JSONValue) {
        if paused, case .object(let o) = e {
            let type = o["type"]?.stringValue
            if type == "stats" || (type == "message" && o["ch"]?.stringValue == "state") { return }
        }
        events.append(e)
    }

    /// Once per display frame (not while paused): the batch for the page, `{ events: [...] }`, or nil.
    public func takeBatch() -> String? {
        guard !paused, !events.isEmpty else { return nil }
        let batch = BleWire.json(.object(["events": .array(events)]))
        events = []
        return batch
    }
}
