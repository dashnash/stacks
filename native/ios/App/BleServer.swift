import CoreBluetooth
import QuartzCore
import StacksShellCore
import UIKit

/// `ble.*` (#177, docs/specs/177-bluetooth-controllers.md): the phone as a Bluetooth LE peripheral
/// serving a game link to a desktop tab (Web Bluetooth). The link's logic is `BleSession` in Core
/// (tested on Linux against native/protocol/ble-v1.json); this is the radio. One link per page;
/// everything stops when the page goes away (`reset`).
///
/// The peripheral manager is created on first use, which is when iOS asks for Bluetooth (the
/// purpose string is NSBluetoothAlwaysUsageDescription). `UIBackgroundModes` has
/// `bluetooth-peripheral`, so the link stays up while the app is in the background.
@MainActor
final class BleServer: NSObject {
    private weak var shell: Shell?
    private var manager: CBPeripheralManager?
    private var stateWaiters: [CheckedContinuation<Void, Never>] = []

    private var session: BleSession?
    private var channel: String?
    private var serves = 0
    private var service: CBMutableService?
    private var up: CBMutableCharacteristic?
    /// The one desktop served; others are ignored until it goes.
    private var central: CBCentral?
    /// A frame `updateValue` refused (the radio's queue was full): sent again when it's ready.
    private var heldFrame: Data?
    private var timer: Timer?
    private var link: CADisplayLink?
    private var observers: [NSObjectProtocol] = []

    init(shell: Shell?) {
        self.shell = shell
        super.init()
        let center = NotificationCenter.default
        observers.append(center.addObserver(forName: UIApplication.didEnterBackgroundNotification, object: nil, queue: .main) { [weak self] _ in
            MainActor.assumeIsolated { self?.backgrounded(true) }
        })
        observers.append(center.addObserver(forName: UIApplication.willEnterForegroundNotification, object: nil, queue: .main) { [weak self] _ in
            MainActor.assumeIsolated { self?.backgrounded(false) }
        })
    }

    deinit {
        for o in observers { NotificationCenter.default.removeObserver(o) }
    }

    // MARK: Status and permission

    static var authorization: String {
        switch CBManager.authorization {
        case .allowedAlways: return "allowed"
        case .denied: return "denied"
        case .restricted: return "restricted"
        default: return "notDetermined"
        }
    }

    private static func name(_ state: CBManagerState) -> String {
        switch state {
        case .poweredOn: return "poweredOn"
        case .poweredOff: return "poweredOff"
        case .unauthorized: return "unauthorized"
        case .unsupported: return "unsupported"
        case .resetting: return "resetting"
        default: return "unknown"
        }
    }

    /// `ble.status`: never prompts (no manager is made before permission was asked for).
    func status() async -> JSONValue {
        let auth = Self.authorization
        guard auth == "allowed" else {
            return .object(["state": .string("unauthorized"), "authorization": .string(auth)])
        }
        let m = await readyManager()
        return .object(["state": .string(Self.name(m.state)), "authorization": .string(auth)])
    }

    /// `ble.requestPermission`: iOS asks the first time (making the manager is what asks).
    func requestPermission() async -> String {
        if Self.authorization == "notDetermined" { _ = await readyManager() }
        return Self.authorization == "allowed" ? "granted" : "denied"
    }

    /// The manager, once it knows its state (after the person answered the prompt, if one showed).
    private func readyManager() async -> CBPeripheralManager {
        let m: CBPeripheralManager
        if let manager {
            m = manager
        } else {
            m = CBPeripheralManager(delegate: self, queue: nil, options: [CBPeripheralManagerOptionShowPowerAlertKey: false])
            manager = m
        }
        if m.state == .unknown || m.state == .resetting {
            await withCheckedContinuation { stateWaiters.append($0) }
        }
        return m
    }

    // MARK: Serve, send, stop

    /// `ble.serve`: one per page, so a running one stops first.
    /// `channel`: the page's own (it listens before calling), or nil to name one here.
    func serve(name: String, channel wanted: String?) async throws -> JSONValue {
        stop()
        if Self.authorization == "notDetermined" { _ = await requestPermission() }
        guard Self.authorization == "allowed" else {
            throw BridgeError(.forbidden, "Bluetooth is off for DashyHQ: turn it on in Settings")
        }
        let m = await readyManager()
        if m.state == .unsupported { throw BridgeError(.unsupported, "This device can't serve Bluetooth LE") }
        serves += 1
        let id = wanted ?? "ble-\(serves)"
        channel = id
        let s = BleSession(name: name, appVersion: shell?.settings.appVersion ?? "")
        session = s
        if UIApplication.shared.applicationState == .background { s.pause() }
        // The reply carries the radio's state now; the channel carries only later changes.
        let state = Self.name(m.state)
        if m.state == .poweredOn { publish() }
        let timer = Timer(timeInterval: 0.25, repeats: true) { [weak self] _ in
            MainActor.assumeIsolated { self?.tick() }
        }
        RunLoop.main.add(timer, forMode: .common)
        self.timer = timer
        let link = CADisplayLink(target: BleDisplayLinkTarget(self), selector: #selector(BleDisplayLinkTarget.tick))
        link.add(to: .main, forMode: .common)
        self.link = link
        return .object(["channel": .string(id), "state": .string(state)])
    }

    /// `ble.send`.
    func send(channel id: String, ch: BleChannel, data: String) -> JSONValue {
        guard id == channel, let s = session else { return .object(["queued": .bool(false)]) }
        let queued = s.send(ch, data)
        afterSession()
        return .object(["queued": .bool(queued)])
    }

    func stop(channel id: String) {
        if id == channel { stop() }
    }

    /// Say goodbye (straight onto the air, as far as the radio takes it), stop advertising, forget.
    func stop() {
        guard let s = session else { return }
        if let up, let central, let manager {
            for f in s.goodbye() {
                if !manager.updateValue(Data(f), for: up, onSubscribedCentrals: [central]) { break }
            }
        }
        manager?.stopAdvertising()
        if let service { manager?.remove(service) }
        timer?.invalidate()
        timer = nil
        link?.invalidate()
        link = nil
        session = nil
        channel = nil
        service = nil
        up = nil
        central = nil
        heldFrame = nil
    }

    /// The page went away.
    func reset() {
        stop()
    }

    // MARK: Radio

    /// Add the service (the system drops it when Bluetooth goes off), then advertise.
    private func publish() {
        guard let m = manager, session != nil, service == nil else { return }
        let info = CBMutableCharacteristic(type: CBUUID(string: BleWire.info), properties: [.read], value: nil, permissions: [.readable])
        let up = CBMutableCharacteristic(type: CBUUID(string: BleWire.up), properties: [.notify], value: nil, permissions: [])
        let down = CBMutableCharacteristic(type: CBUUID(string: BleWire.down), properties: [.writeWithoutResponse], value: nil, permissions: [.writeable])
        let service = CBMutableService(type: CBUUID(string: BleWire.service), primary: true)
        service.characteristics = [info, up, down]
        self.service = service
        self.up = up
        m.add(service)
    }

    private func advertise() {
        guard let m = manager, let s = session, central == nil, !m.isAdvertising else { return }
        m.startAdvertising([CBAdvertisementDataLocalNameKey: s.name, CBAdvertisementDataServiceUUIDsKey: [CBUUID(string: BleWire.service)]])
    }

    /// Send what the session has while the radio takes it.
    private func pump() {
        guard let m = manager, let up, let central, let s = session else { return }
        let now = CACurrentMediaTime() * 1000
        while true {
            guard let frame = heldFrame ?? s.nextFrame(now: now).map({ Data($0) }) else { return }
            if m.updateValue(frame, for: up, onSubscribedCentrals: [central]) {
                heldFrame = nil
            } else {
                heldFrame = frame // peripheralManagerIsReady(toUpdateSubscribers:) comes next
                return
            }
        }
    }

    /// After anything that may have queued frames or ended the link.
    private func afterSession() {
        guard let s = session else { return }
        if s.dropRequested != nil, central != nil {
            // A peripheral can't disconnect a central: stop talking to it. The desktop notices the
            // silence (3 s) and disconnects; meanwhile its frames are ignored. Advertise again.
            central = nil
            heldFrame = nil
            advertise()
            return
        }
        pump()
    }

    private func tick() {
        guard let s = session else { return }
        s.tick(now: CACurrentMediaTime() * 1000)
        afterSession()
    }

    /// Once per display frame: what happened since the last one, to the page.
    fileprivate func flush() {
        guard let channel, let batch = session?.takeBatch(), let webView = shell?.webView else { return }
        webView.evaluateJavaScript(BridgeRouter.emitScript(channel: channel, payloadJSON: batch), completionHandler: nil)
    }

    private func backgrounded(_ yes: Bool) {
        guard let s = session else { return }
        if yes { s.pause() } else { s.unpause() }
        pump()
    }
}

extension BleServer: CBPeripheralManagerDelegate {
    nonisolated func peripheralManagerDidUpdateState(_ peripheral: CBPeripheralManager) {
        MainActor.assumeIsolated {
            let waiting = stateWaiters
            stateWaiters = []
            for w in waiting { w.resume() }
            guard let s = session else { return }
            s.radio(Self.name(peripheral.state))
            if peripheral.state == .poweredOn {
                publish()
            } else {
                // The system took the service away; add it again when Bluetooth is back.
                service = nil
                up = nil
                central = nil
                heldFrame = nil
            }
        }
    }

    nonisolated func peripheralManager(_ peripheral: CBPeripheralManager, didAdd service: CBService, error: Error?) {
        MainActor.assumeIsolated {
            if error != nil {
                self.service = nil
                return
            }
            advertise()
        }
    }

    nonisolated func peripheralManager(_ peripheral: CBPeripheralManager, didReceiveRead request: CBATTRequest) {
        MainActor.assumeIsolated {
            guard let s = session, request.characteristic.uuid == CBUUID(string: BleWire.info) else {
                return peripheral.respond(to: request, withResult: .attributeNotFound)
            }
            // `mtu` is 0 until a central has subscribed; then the frame size it gets.
            let subscribed = central.map { BleWire.clampFrameBytes($0.maximumUpdateValueLength) }
            let value = Data(s.info(subscribedMtu: subscribed))
            guard request.offset <= value.count else { return peripheral.respond(to: request, withResult: .invalidOffset) }
            request.value = value.subdata(in: request.offset..<value.count)
            peripheral.respond(to: request, withResult: .success)
        }
    }

    nonisolated func peripheralManager(_ peripheral: CBPeripheralManager, central: CBCentral, didSubscribeTo characteristic: CBCharacteristic) {
        MainActor.assumeIsolated {
            guard let s = session, characteristic.uuid == CBUUID(string: BleWire.up) else { return }
            // One desktop at a time: a second one hears it's busy (final: it doesn't reconnect) and
            // nothing more. A peripheral can't disconnect a central; the screen hangs up on this.
            if let current = self.central, current.identifier != central.identifier {
                for f in BleWire.busyFrames(frameBytes: central.maximumUpdateValueLength) {
                    if !peripheral.updateValue(Data(f), for: characteristic as! CBMutableCharacteristic, onSubscribedCentrals: [central]) { break }
                }
                return
            }
            self.central = central
            heldFrame = nil
            peripheral.stopAdvertising()
            s.subscribed(frameBytes: central.maximumUpdateValueLength, now: CACurrentMediaTime() * 1000)
            pump()
        }
    }

    nonisolated func peripheralManager(_ peripheral: CBPeripheralManager, central: CBCentral, didUnsubscribeFrom characteristic: CBCharacteristic) {
        MainActor.assumeIsolated {
            guard let s = session, central.identifier == self.central?.identifier else { return }
            self.central = nil
            heldFrame = nil
            s.disconnected("closed")
            advertise()
        }
    }

    nonisolated func peripheralManager(_ peripheral: CBPeripheralManager, didReceiveWrite requests: [CBATTRequest]) {
        MainActor.assumeIsolated {
            guard let s = session else { return }
            let now = CACurrentMediaTime() * 1000
            for r in requests where r.characteristic.uuid == CBUUID(string: BleWire.down) && r.central.identifier == central?.identifier {
                if let v = r.value { s.frame([UInt8](v), now: now) }
            }
            // Writes wake the app in the background too: keep the link's clock going.
            s.tick(now: now)
            afterSession()
        }
    }

    nonisolated func peripheralManagerIsReady(toUpdateSubscribers peripheral: CBPeripheralManager) {
        MainActor.assumeIsolated { pump() }
    }
}

/// CADisplayLink keeps its target; this keeps it from keeping the server.
@MainActor
private final class BleDisplayLinkTarget: NSObject {
    private weak var server: BleServer?

    init(_ server: BleServer) {
        self.server = server
    }

    @objc func tick() {
        server?.flush()
    }
}
