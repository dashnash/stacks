import Foundation
import XCTest
@testable import StacksShellCore

/// native/protocol/ble-v1.json: the frames packages/native (ble-wire.ts) tests against too.
private func wire() throws -> [String: JSONValue] {
    var url = URL(fileURLWithPath: #filePath)
    for _ in 0..<5 { url.deleteLastPathComponent() } // …/native
    let file = try JSONDecoder().decode(JSONValue.self, from: Data(contentsOf: url.appendingPathComponent("protocol/ble-v1.json")))
    guard case .object(let root) = file else { throw XCTSkip("ble-v1.json is not an object") }
    return root
}

private func hex(_ bytes: [UInt8]) -> String {
    bytes.map { String(format: "%02x", $0) }.joined()
}

private func unhex(_ s: String) -> [UInt8] {
    var out: [UInt8] = []
    var it = Array(s.utf8)[...]
    while it.count >= 2 {
        out.append(UInt8(String(decoding: it.prefix(2), as: UTF8.self), radix: 16)!)
        it = it.dropFirst(2)
    }
    return out
}

private func number(_ v: JSONValue?) -> Int? {
    if case .number(let n)? = v { return Int(n) }
    return nil
}

private final class Collected {
    var messages: [(BleChannel, String)] = []
    var broken: [String] = []
    var oversize: [(BleChannel, Int)] = []
    lazy var reader = BleFrameReader(
        onMessage: { [unowned self] ch, t in self.messages.append((ch, t)) },
        onBroken: { [unowned self] why in self.broken.append(why) },
        onOversize: { [unowned self] ch, n in self.oversize.append((ch, n)) }
    )
}

final class BleWireFileTests: XCTestCase {
    func testTheServiceNameAndTimingsMatchTheFile() throws {
        let w = try wire()
        guard case .object(let gatt)? = w["gatt"], case .object(let timing)? = w["timing"], case .object(let name)? = w["name"] else { return XCTFail("missing sections") }
        XCTAssertEqual(gatt["service"]?.stringValue, BleWire.service)
        XCTAssertEqual(gatt["info"]?.stringValue, BleWire.info)
        XCTAssertEqual(gatt["up"]?.stringValue, BleWire.up)
        XCTAssertEqual(gatt["down"]?.stringValue, BleWire.down)
        XCTAssertEqual(name["pattern"]?.stringValue, "^DQ[A-Z0-9]{4}$")
        XCTAssertTrue(BleWire.isName(name["example"]?.stringValue ?? ""))
        XCTAssertEqual(number(timing["keepaliveMs"]), Int(BleWire.keepaliveMs))
        XCTAssertEqual(number(timing["silenceMs"]), Int(BleWire.silenceMs))
        XCTAssertEqual(number(timing["maxQueuedBytes"]), BleWire.maxQueuedBytes)
        XCTAssertEqual(number(timing["minFrameBytes"]), BleWire.minFrameBytes)
        XCTAssertEqual(number(timing["maxFrameBytes"]), BleWire.maxFrameBytes)
        if let max = number(timing["maxMessageBytes"]) { XCTAssertEqual(max, BleWire.maxMessageBytes) }
        XCTAssertEqual(number(w["version"]), Int(BleWire.wireVersion))
    }

    func testEncodesEveryCaseByteForByteAndReadsItBack() throws {
        guard case .array(let cases)? = try wire()["encode"] else { return XCTFail("no encode cases") }
        XCTAssertFalse(cases.isEmpty)
        for c in cases {
            guard case .object(let o) = c, let ch = o["ch"]?.stringValue.flatMap(BleChannel.init(rawValue:)), let seq = number(o["seq"]),
                  let text = o["text"]?.stringValue, let fb = number(o["frameBytes"]), case .array(let frames)? = o["frames"] else {
                return XCTFail("bad case \(c)")
            }
            let name = o["name"]?.stringValue ?? "?"
            let encoded = BleWire.encodeFrames(ch, seq: seq, text: text, frameBytes: fb)
            XCTAssertEqual(encoded.map(hex), frames.compactMap { $0.stringValue }, name)
            if ch == .state || seq == 0 {
                let r = Collected()
                for f in encoded { r.reader.push(f) }
                XCTAssertEqual(r.messages.map { $0.1 }, [text], name)
                XCTAssertEqual(r.messages.map { $0.0 }, [ch], name)
            }
        }
    }

    func testReadsEveryCaseAsTheFileSays() throws {
        guard case .array(let cases)? = try wire()["read"] else { return XCTFail("no read cases") }
        XCTAssertFalse(cases.isEmpty)
        for c in cases {
            guard case .object(let o) = c, case .array(let frames)? = o["frames"], case .array(let messages)? = o["messages"] else { return XCTFail("bad case \(c)") }
            let name = o["name"]?.stringValue ?? "?"
            let r = Collected()
            for f in frames { r.reader.push(unhex(f.stringValue ?? "")) }
            let want: [[String]] = messages.compactMap { m in
                guard case .array(let pair) = m else { return nil }
                return pair.compactMap { $0.stringValue }
            }
            XCTAssertEqual(r.messages.map { [$0.0.rawValue, $0.1] }, want, name)
            XCTAssertEqual(!r.broken.isEmpty, o["broken"] == .bool(true), name)
        }
    }
}

final class BleFramingTests: XCTestCase {
    func testHeaders() {
        let frames = BleWire.encodeFrames(.event, seq: 0x1234, text: String(repeating: "x", count: 70), frameBytes: 64)
        XCTAssertEqual(frames.count, 2)
        XCTAssertEqual(BleWire.readHeader(frames[0]), .init(ch: .event, first: true, last: false, seq: 0x1234))
        XCTAssertEqual(BleWire.readHeader(frames[1]), .init(ch: .event, first: false, last: true, seq: 0x1234))
        XCTAssertNil(BleWire.readHeader([0x01]))
        XCTAssertNil(BleWire.readHeader([0xf4, 0, 0]))
        XCTAssertNil(BleWire.readHeader([UInt8](repeating: 0x0c, count: 513)))
    }

    func testASecondDesktopHearsBusyAsItsFirstControlMessage() throws {
        let r = Collected()
        for f in BleWire.busyFrames(frameBytes: 23) { r.reader.push(f) }
        XCTAssertEqual(r.messages.map { "\($0.0.rawValue) \($0.1)" }, [#"control {"refused":"busy"}"#])
        // The wire file lists it among the control messages.
        guard case .object(let control)? = try wire()["control"] else { return XCTFail("no control") }
        let listed = control.values.contains { v in
            if case .array(let a) = v { return a.contains(.object(["refused": .string("busy")])) }
            return false
        }
        XCTAssertTrue(listed)
    }

    func testNames() {
        XCTAssertTrue(BleWire.isName("DQK7RM"))
        XCTAssertFalse(BleWire.isName("DQk7rm"))
        XCTAssertFalse(BleWire.isName("DQK7RM1"))
        XCTAssertFalse(BleWire.isName("XXK7RM"))
    }

    func testRoundTripsAtEveryFrameSize() {
        let text = "{\"i\":{\"samples\":\"" + String(repeating: "é", count: 400) + "\"}}"
        for fb in [64, 185, 247, 512] {
            let r = Collected()
            for f in BleWire.encodeFrames(.state, seq: 3, text: text, frameBytes: fb) {
                XCTAssertLessThanOrEqual(f.count, fb)
                r.reader.push(f)
            }
            XCTAssertEqual(r.messages.map { $0.1 }, [text])
        }
    }

    func testAnOversizeMessageIsSkippedNotFatalAndOrderHolds() {
        let r = Collected()
        r.reader = BleFrameReader(maxMessageBytes: 100, onMessage: { [unowned r] ch, t in r.messages.append((ch, t)) }, onBroken: { [unowned r] w in r.broken.append(w) }, onOversize: { [unowned r] ch, n in r.oversize.append((ch, n)) })
        for f in BleWire.encodeFrames(.event, seq: 0, text: String(repeating: "e", count: 300), frameBytes: 64) { r.reader.push(f) }
        for f in BleWire.encodeFrames(.event, seq: 1, text: "{\"ok\":1}", frameBytes: 64) { r.reader.push(f) }
        for f in BleWire.encodeFrames(.state, seq: 0, text: String(repeating: "s", count: 300), frameBytes: 64) { r.reader.push(f) }
        for f in BleWire.encodeFrames(.state, seq: 1, text: "{\"n\":1}", frameBytes: 64) { r.reader.push(f) }
        XCTAssertEqual(r.broken, [])
        XCTAssertEqual(r.oversize.map { $0.0 }, [.event, .state])
        XCTAssertEqual(r.messages.map { $0.1 }, ["{\"ok\":1}", "{\"n\":1}"])
    }

    func testEventTextThatIsNotUTF8BreaksTheLink() {
        let r = Collected()
        r.reader.push([0x0e, 0, 0, 0xff, 0xfe])
        XCTAssertEqual(r.broken.count, 1)
        XCTAssertTrue(r.reader.broken)
    }

    func testTheOutboxSendsControlThenEventsThenTheNewestState() {
        let o = BleOutbox(frameBytes: 64)
        o.setState("{\"s\":1}")
        o.setState("{\"s\":2}")
        o.push(.event, "{\"e\":1}")
        o.push(.control, "{\"k\":1}")
        let r = Collected()
        while let f = o.next() { r.reader.push(f) }
        XCTAssertEqual(r.messages.map { "\($0.0.rawValue) \($0.1)" }, ["control {\"k\":1}", "event {\"e\":1}", "state {\"s\":2}"])
        XCTAssertEqual(o.dropped, 1)
        XCTAssertFalse(o.pending)
        XCTAssertEqual(o.sentFrames, 3)
    }

    func testTheOutboxFinishesAStartedStateMessage() {
        let o = BleOutbox(frameBytes: 64)
        let big = { (n: Int) in "{\"n\":\(n),\"pad\":\"" + String(repeating: "x", count: 150) + "\"}" }
        o.setState(big(1))
        let r = Collected()
        r.reader.push(o.next()!)
        o.setState(big(2))
        o.setState(big(3))
        while let f = o.next() { r.reader.push(f) }
        XCTAssertEqual(r.messages.map { $0.1 }, [big(1), big(3)])
    }

    func testTheOutboxRefusesMoreThan64KBOfEvents() {
        let o = BleOutbox(frameBytes: 512)
        let chunk = String(repeating: "x", count: 4000)
        var ok = 0
        while o.push(.event, chunk) { ok += 1 }
        XCTAssertEqual(ok, 16)
        for _ in 0..<10 { _ = o.next() }
        XCTAssertTrue(o.push(.event, chunk))
        o.reset()
        o.push(.event, "{}")
        XCTAssertEqual(BleWire.readHeader(o.next()!)?.seq, 0)
    }
}

final class BleSessionTests: XCTestCase {
    private func batch(_ s: BleSession) -> [[String: JSONValue]] {
        guard let text = s.takeBatch(), case .object(let o)? = try? JSONDecoder().decode(JSONValue.self, from: Data(text.utf8)), case .array(let events)? = o["events"] else { return [] }
        return events.compactMap { if case .object(let e) = $0 { return e } else { return nil } }
    }

    /// The desktop's reader for each session (sequence numbers run on across calls).
    private var readers: [ObjectIdentifier: Collected] = [:]

    private func frames(_ s: BleSession, now: Double = 0) -> [(BleChannel, String)] {
        let r = readers[ObjectIdentifier(s)] ?? Collected()
        readers[ObjectIdentifier(s)] = r
        let before = r.messages.count
        while let f = s.nextFrame(now: now) { r.reader.push(f) }
        XCTAssertEqual(r.broken, [])
        return Array(r.messages[before...])
    }

    func testInfoSaysMtuZeroUntilACentralSubscribes() throws {
        let s = BleSession(name: "DQK7RM", appVersion: "1.3.0")
        XCTAssertEqual(String(decoding: s.info(subscribedMtu: nil), as: UTF8.self), #"{"app":"1.3.0","code":"K7RM","mtu":0,"v":1}"#)
        XCTAssertEqual(String(decoding: s.info(subscribedMtu: 182), as: UTF8.self), #"{"app":"1.3.0","code":"K7RM","mtu":182,"v":1}"#)
    }

    func testCarriesMessagesBothWaysAndKeepsKeepalivesAndByeFromThePage() {
        let s = BleSession(name: "DQK7RM", appVersion: "1.3.0")
        s.subscribed(frameBytes: 182, now: 0)
        XCTAssertEqual(batch(s).map { $0["type"]?.stringValue }, ["connected"])
        XCTAssertTrue(s.send(.control, #"{"hello":{"ticket":"t"}}"#))
        XCTAssertTrue(s.send(.state, #"{"i":1}"#))
        XCTAssertTrue(s.send(.state, #"{"i":2}"#))
        XCTAssertEqual(frames(s).map { $0.1 }, [#"{"hello":{"ticket":"t"}}"#, #"{"i":2}"#])
        for f in BleWire.encodeFrames(.control, seq: 0, text: #"{"k":1}"#, frameBytes: 182) { s.frame(f, now: 10) }
        for f in BleWire.encodeFrames(.event, seq: 0, text: #"{"welcome":{}}"#, frameBytes: 182) { s.frame(f, now: 10) }
        XCTAssertEqual(batch(s).map { $0["data"]?.stringValue }, [#"{"welcome":{}}"#])
        for f in BleWire.encodeFrames(.control, seq: 1, text: #"{"bye":true}"#, frameBytes: 182) { s.frame(f, now: 20) }
        XCTAssertEqual(batch(s).map { $0["reason"]?.stringValue }, ["closed"])
        XCTAssertFalse(s.connected)
        XCTAssertNil(s.dropRequested)
        XCTAssertFalse(s.send(.event, "{}"))
    }

    func testKeepaliveAfterASecondAndDropAfterThreeOfSilence() {
        let s = BleSession(name: "DQK7RM", appVersion: "1.3.0")
        s.subscribed(frameBytes: 182, now: 0)
        _ = batch(s)
        s.tick(now: 1000)
        XCTAssertEqual(frames(s, now: 1000).map { $0.1 }, [#"{"k":1}"#])
        XCTAssertEqual(batch(s).first?["type"]?.stringValue, "stats")
        s.tick(now: 3001)
        XCTAssertEqual(s.dropRequested, "silent")
        XCTAssertEqual(batch(s).last?["reason"]?.stringValue, "silent")
    }

    func testPausedTellsTheDesktopHoldsEventsAndDropsStaleStates() {
        let s = BleSession(name: "DQK7RM", appVersion: "1.3.0")
        s.subscribed(frameBytes: 182, now: 0)
        _ = batch(s)
        s.pause()
        XCTAssertEqual(frames(s).map { $0.1 }, [#"{"pause":true}"#])
        XCTAssertFalse(s.send(.state, "{}"))
        for f in BleWire.encodeFrames(.event, seq: 0, text: #"{"event":"round over"}"#, frameBytes: 182) { s.frame(f, now: 5) }
        for f in BleWire.encodeFrames(.state, seq: 0, text: #"{"n":1}"#, frameBytes: 182) { s.frame(f, now: 5) }
        s.tick(now: 1200)
        XCTAssertNil(s.takeBatch())
        s.unpause()
        XCTAssertEqual(batch(s).map { $0["data"]?.stringValue }, [#"{"event":"round over"}"#])
        XCTAssertEqual(frames(s).map { $0.1 }.last, #"{"pause":false}"#)
    }

    func testBluetoothOffDropsTheLinkAndGoodbyeSaysBye() {
        let s = BleSession(name: "DQK7RM", appVersion: "1.3.0")
        s.subscribed(frameBytes: 182, now: 0)
        s.radio("poweredOff")
        XCTAssertEqual(batch(s).map { $0["type"]?.stringValue }, ["connected", "disconnected", "state"])
        s.subscribed(frameBytes: 64, now: 0)
        XCTAssertTrue(s.send(.event, #"{"over":{"reason":"left"}}"#))
        let r = Collected()
        for f in s.goodbye() { r.reader.push(f) }
        // Queued events go out before the goodbye.
        XCTAssertEqual(r.messages.map { $0.1 }, [#"{"over":{"reason":"left"}}"#, #"{"bye":true}"#])
        XCTAssertFalse(s.connected)
    }

    func testABrokenLinkAndABackedUpQueueAreDropped() {
        let s = BleSession(name: "DQK7RM", appVersion: "1.3.0")
        s.subscribed(frameBytes: 182, now: 0)
        for f in BleWire.encodeFrames(.event, seq: 4, text: "{}", frameBytes: 182) { s.frame(f, now: 1) }
        XCTAssertEqual(s.dropRequested?.hasPrefix("broken"), true)
        s.subscribed(frameBytes: 512, now: 0)
        let chunk = String(repeating: "x", count: 4000)
        var sent = 0
        while s.send(.event, chunk) { sent += 1 }
        XCTAssertEqual(sent, 16)
        XCTAssertEqual(s.dropRequested, "backed up")
    }

    func testServeAndSendArguments() throws {
        XCTAssertEqual(try BleKit.serveName(["name": .string("DQK7RM")]), "DQK7RM")
        XCTAssertThrowsError(try BleKit.serveName(["name": .string("Ann's phone")]))
        XCTAssertEqual(BleKit.serveChannel(["channel": .string("ble-k3x9q2")]), "ble-k3x9q2")
        XCTAssertNil(BleKit.serveChannel([:]))
        XCTAssertNil(BleKit.serveChannel(["channel": .string("ble-")]))
        XCTAssertNil(BleKit.serveChannel(["channel": .string("ble-K3X")]))
        XCTAssertNil(BleKit.serveChannel(["channel": .string("motion-1")]))
        XCTAssertNil(BleKit.serveChannel(["channel": .string("ble-" + String(repeating: "a", count: 33))]))
        let s = try BleKit.send(["channel": .string("ble-1"), "ch": .string("event"), "data": .string("{}")])
        XCTAssertEqual(s.ch, .event)
        XCTAssertThrowsError(try BleKit.send(["channel": .string("ble-1"), "ch": .string("nope"), "data": .string("{}")]))
    }
}
