@preconcurrency import AVFoundation
import StacksShellCore
import UIKit
import Vision

/// `body.*` (native/protocol/v1.json, #179): the front camera, Vision's 2D body pose and person
/// mask, and the stream to the page. Only coordinates leave this file (`BodyStream` writes them):
/// no picture is kept, written, sent or encoded, and every pixel buffer is let go in the delegate.
/// The rules (rates, outline, stats, degrading, the wire format) are in Core and tested on Linux.
@MainActor
final class BodyTracker {
    private weak var shell: Shell?
    private let session = AVCaptureSession()
    private let sessionQueue = DispatchQueue(label: "ninja.dashnash.stacks.body.session")
    private let capture = BodyCapture()
    private var channel: String?
    private var streams = 0
    private var link: CADisplayLink?
    private var preview: BodyPreview?
    private var observers: [NSObjectProtocol] = []
    private var configured = false
    /// Each start (and each stop) bumps it: a start that awaited past a newer one gives up.
    private var attempt = 0
    private var starting = false
    private var paused = false

    var running: Bool { channel != nil }
    /// Running, or on its way (asking for the camera, configuring it): `camera.locate` must wait.
    var busy: Bool { running || starting }

    init(shell: Shell) {
        self.shell = shell
        let center = NotificationCenter.default
        // Paused in the background (iOS stops the camera anyway); picks up again on return.
        observers.append(center.addObserver(forName: UIApplication.willResignActiveNotification, object: nil, queue: .main) { [weak self] _ in
            MainActor.assumeIsolated { self?.pause() }
        })
        observers.append(center.addObserver(forName: UIApplication.didBecomeActiveNotification, object: nil, queue: .main) { [weak self] _ in
            MainActor.assumeIsolated { self?.resume() }
        })
        observers.append(center.addObserver(forName: ProcessInfo.thermalStateDidChangeNotification, object: nil, queue: .main) { [weak self] _ in
            MainActor.assumeIsolated { self?.thermalChanged() }
        })
        observers.append(center.addObserver(forName: AVCaptureSession.wasInterruptedNotification, object: session, queue: .main) { [weak self] _ in
            MainActor.assumeIsolated { self?.setState("interrupted") }
        })
        observers.append(center.addObserver(forName: AVCaptureSession.interruptionEndedNotification, object: session, queue: .main) { [weak self] _ in
            MainActor.assumeIsolated { self?.setState(self?.paused == true ? "paused" : "running") }
        })
        observers.append(center.addObserver(forName: AVCaptureSession.runtimeErrorNotification, object: session, queue: .main) { [weak self] _ in
            MainActor.assumeIsolated { self?.end(.failed, "The camera stopped") }
        })
    }

    deinit {
        for o in observers { NotificationCenter.default.removeObserver(o) }
    }

    // MARK: Permission

    /// `body.requestPermission`: iOS asks the first time.
    static func requestPermission() async -> String {
        switch AVCaptureDevice.authorizationStatus(for: .video) {
        case .authorized: return "granted"
        case .notDetermined: return await AVCaptureDevice.requestAccess(for: .video) ? "granted" : "denied"
        default: return "denied"
        }
    }

    // MARK: Start and stop

    /// `body.start`: one stream per page, so a running one stops first.
    func start(_ start: BodyKit.Start) async throws -> JSONValue {
        stop()
        let mine = attempt
        starting = true
        defer { if attempt == mine { starting = false } }
        // After each wait: a newer start, a stop or the page going away wins, and this one gives up.
        func stillWanted() throws {
            guard attempt == mine else { throw BridgeError(.cancelled, "Body tracking was started again or stopped") }
        }
        guard await Self.requestPermission() == "granted" else {
            throw BridgeError(.forbidden, "Camera access is off for DashyHQ: turn it on in Settings")
        }
        try stillWanted()
        guard let device = AVCaptureDevice.default(.builtInWideAngleCamera, for: .video, position: .front) else {
            throw BridgeError(.unsupported, "This device has no front camera")
        }
        guard let shell, let presenter = shell.presenter else { throw BridgeError(.failed, "Nothing to show the camera on") }
        try await configure(device)
        try stillWanted()

        streams += 1
        let id = "body-\(streams)"
        channel = id
        let clock = session.synchronizationClock ?? CMClockGetHostTimeClock()
        var stream = BodyStream(start)
        stream.thermal(Self.thermalName(), now: CMClockGetTime(clock).seconds)
        capture.begin(stream, clock: clock)

        let preview = BodyPreview(session: session, start: start) { [weak self] in self?.end(.cancelled, "Stopped") }
        self.preview = preview
        preview.show(on: presenter)
        if let height = preview.insetHeight { setInset(height) }

        let link = CADisplayLink(target: BodyLinkTarget(self), selector: #selector(BodyLinkTarget.tick))
        link.add(to: .main, forMode: .common)
        self.link = link
        let session = session
        sessionQueue.async { if !session.isRunning { session.startRunning() } }
        return BodyKit.started(channel: id, start)
    }

    func stop(channel id: String) {
        if id == channel { stop() }
    }

    /// Stop now, saying nothing more to the page (it asked, or it went away).
    func stop() {
        attempt += 1 // any start still waiting gives up
        starting = false
        guard channel != nil else { return }
        channel = nil
        paused = false
        link?.invalidate()
        link = nil
        capture.end()
        let session = session
        sessionQueue.async { session.stopRunning() }
        preview?.hide()
        preview = nil
        setInset(nil)
    }

    /// The person pressed Stop, or the camera failed: tell the page, then stop.
    private func end(_ code: BridgeErrorCode, _ message: String) {
        guard channel != nil else { return }
        capture.with { $0.finish(code, message) }
        flush()
        stop()
    }

    // MARK: Each display frame

    fileprivate func flush() {
        guard let channel, let webView = shell?.webView else { return }
        let (json, latest) = capture.flush()
        if let json {
            webView.evaluateJavaScript(BridgeRouter.emitScript(channel: channel, payloadJSON: json), completionHandler: nil)
        }
        if let latest { preview?.draw(latest) }
    }

    // MARK: Lifecycle

    private func pause() {
        guard running else { return }
        paused = true
        setState("paused")
        flush()
        let session = session
        sessionQueue.async { session.stopRunning() }
    }

    private func resume() {
        guard running else { return }
        paused = false
        let session = session
        sessionQueue.async { if !session.isRunning { session.startRunning() } }
        setState("running")
    }

    private func setState(_ state: String) {
        guard running else { return }
        capture.with {
            $0.state = state
            $0.statsSoon()
        }
    }

    private func thermalChanged() {
        guard running else { return }
        let name = Self.thermalName()
        let now = capture.now()
        capture.with {
            $0.thermal(name, now: now)
            $0.statsSoon()
        }
    }

    static func thermalName() -> String {
        switch ProcessInfo.processInfo.thermalState {
        case .nominal: return "nominal"
        case .fair: return "fair"
        case .serious: return "serious"
        case .critical: return "critical"
        @unknown default: return "serious"
        }
    }

    /// `--stacks-native-body-inset` on the page while the inset view shows (nil takes it away).
    private func setInset(_ height: CGFloat?) {
        let value = height.map { "\"\(Int($0.rounded()))px\"" } ?? "null"
        let js = "document.documentElement.style.setProperty('--stacks-native-body-inset', \(value));"
        shell?.webView.evaluateJavaScript(js, completionHandler: nil)
    }

    // MARK: The camera

    private func configure(_ device: AVCaptureDevice) async throws {
        let session = session
        let capture = capture
        let first = !configured
        try await withCheckedThrowingContinuation { (c: CheckedContinuation<Void, Error>) in
            sessionQueue.async {
                do {
                    session.beginConfiguration()
                    defer { session.commitConfiguration() }
                    for input in session.inputs { session.removeInput(input) }
                    session.sessionPreset = .hd1280x720
                    let input = try AVCaptureDeviceInput(device: device)
                    guard session.canAddInput(input) else { throw BridgeError(.failed, "The camera is in use") }
                    session.addInput(input)
                    if first {
                        let output = AVCaptureVideoDataOutput()
                        // Vision takes the camera's own bi-planar format; BGRA would cost a conversion (TN3121).
                        output.videoSettings = [kCVPixelBufferPixelFormatTypeKey as String: kCVPixelFormatType_420YpCbCr8BiPlanarVideoRange]
                        output.alwaysDiscardsLateVideoFrames = true
                        output.setSampleBufferDelegate(capture, queue: capture.queue)
                        guard session.canAddOutput(output) else { throw BridgeError(.failed, "The camera is in use") }
                        session.addOutput(output)
                    }
                    if let connection = session.outputs.first?.connection(with: .video) {
                        // Measured in the unmirrored picture; only the preview is mirrored.
                        if connection.isVideoMirroringSupported {
                            connection.automaticallyAdjustsVideoMirroring = false
                            connection.isVideoMirrored = false
                        }
                        if connection.isVideoStabilizationSupported { connection.preferredVideoStabilizationMode = .off }
                    }
                    let thirty = CMTime(value: 1, timescale: 30)
                    if device.activeFormat.videoSupportedFrameRateRanges.contains(where: { $0.minFrameRate <= 30 && $0.maxFrameRate >= 30 }) {
                        try device.lockForConfiguration()
                        device.activeVideoMinFrameDuration = thirty
                        device.unlockForConfiguration()
                    }
                    c.resume()
                } catch let e as BridgeError {
                    c.resume(throwing: e)
                } catch {
                    c.resume(throwing: BridgeError(.failed, "Couldn't open the camera: \(error.localizedDescription)"))
                }
            }
        }
        configured = true
        // Center Stage would crop and follow the person: the coordinates need the whole picture.
        AVCaptureDevice.centerStageControlMode = .app
        AVCaptureDevice.isCenterStageEnabled = false
    }
}

/// What the preview draws: the followed body's points and the outline, in picture fractions.
struct BodyDrawing: Sendable {
    var joints: [BodyJoint: BodyXY]
    var outline: [BodyXY]
    var tracked: Bool
}

/// The camera's delegate, on its own queue. Holds the stream behind a lock: the camera queue adds
/// frames, the main thread flushes them.
private final class BodyCapture: NSObject, AVCaptureVideoDataOutputSampleBufferDelegate, @unchecked Sendable {
    let queue = DispatchQueue(label: "ninja.dashnash.stacks.body.frames", qos: .userInteractive)
    private let lock = NSLock()
    private var stream: BodyStream?
    private var latest: BodyDrawing?
    private var clock: CMClock = CMClockGetHostTimeClock()
    // Camera queue only.
    private var handler = VNSequenceRequestHandler()
    private var pose = VNDetectHumanBodyPoseRequest()
    private var segmentation = VNGeneratePersonSegmentationRequest()

    private static let joints: [(VNHumanBodyPoseObservation.JointName, BodyJoint)] = [
        (.nose, .nose), (.leftEye, .leftEye), (.rightEye, .rightEye), (.leftEar, .leftEar), (.rightEar, .rightEar), (.neck, .neck),
        (.leftShoulder, .leftShoulder), (.rightShoulder, .rightShoulder), (.leftElbow, .leftElbow), (.rightElbow, .rightElbow),
        (.leftWrist, .leftWrist), (.rightWrist, .rightWrist), (.root, .root), (.leftHip, .leftHip), (.rightHip, .rightHip),
        (.leftKnee, .leftKnee), (.rightKnee, .rightKnee), (.leftAnkle, .leftAnkle), (.rightAnkle, .rightAnkle),
    ]

    func begin(_ stream: BodyStream, clock: CMClock) {
        lock.withLock {
            self.stream = stream
            self.latest = nil
            self.clock = clock
        }
        queue.async {
            // Fresh requests: segmentation keeps state from frame to frame.
            self.handler = VNSequenceRequestHandler()
            self.pose = VNDetectHumanBodyPoseRequest()
            let s = VNGeneratePersonSegmentationRequest()
            s.qualityLevel = .balanced
            s.outputPixelFormat = kCVPixelFormatType_OneComponent8
            self.segmentation = s
        }
    }

    func end() {
        lock.withLock {
            stream = nil
            latest = nil
        }
    }

    func now() -> Double {
        lock.withLock { CMClockGetTime(clock).seconds }
    }

    func with(_ change: (inout BodyStream) -> Void) {
        lock.withLock {
            guard var s = stream else { return }
            change(&s)
            stream = s
        }
    }

    /// The batch for the page, and what the preview should draw.
    func flush() -> (String?, BodyDrawing?) {
        lock.withLock {
            guard var s = stream else { return (nil, nil) }
            let json = s.flush(now: CMClockGetTime(clock).seconds)
            stream = s
            return (json, latest)
        }
    }

    func captureOutput(_ output: AVCaptureOutput, didOutput sampleBuffer: CMSampleBuffer, from connection: AVCaptureConnection) {
        guard let pixels = CMSampleBufferGetImageBuffer(sampleBuffer) else { return }
        let captured = CMSampleBufferGetPresentationTimeStamp(sampleBuffer).seconds
        let decision: (start: BodyKit.Start, process: Bool, outline: Bool)? = lock.withLock {
            guard var s = stream else { return nil }
            let d = s.take(captured: captured, now: CMClockGetTime(clock).seconds)
            stream = s
            return (s.start, d.process, d.outline)
        }
        guard let decision, decision.process else { return }

        var requests: [VNRequest] = [pose]
        if decision.outline { requests.append(segmentation) }
        let visionStart = now()
        do {
            // The buffer is the sensor's landscape picture; `.right` is the phone upright in
            // portrait (Vision turns its coordinates, no pixels are rotated).
            try handler.perform(requests, on: pixels, orientation: .right)
        } catch {
            let t = now()
            with { $0.failed(now: t) }
            return
        }
        let done = now()
        let bodies = (pose.results ?? []).map(Self.body)
        var outline: [BodyXY]?
        if decision.outline, let mask = segmentation.results?.first?.pixelBuffer {
            outline = Self.outline(mask, points: decision.start.outlinePoints)
        }
        let followed = TrackedBody.biggest(bodies, threshold: decision.start.minConfidence)
        let drawing = BodyDrawing(
            joints: (followed?.joints ?? [:]).filter { $0.value.confidence >= decision.start.minConfidence }.mapValues(\.point),
            outline: outline ?? [],
            tracked: followed?.tracked(decision.start.mode, threshold: decision.start.minConfidence) ?? false
        )
        lock.withLock {
            guard var s = stream else { return }
            s.add(captured: captured, now: done, visionMs: (done - visionStart) * 1000, bodies: bodies, outline: outline)
            stream = s
            // Keep the last outline on screen between the frames that trace one.
            latest = BodyDrawing(joints: drawing.joints, outline: decision.outline ? drawing.outline : latest?.outline ?? [], tracked: drawing.tracked)
        }
    }

    func captureOutput(_ output: AVCaptureOutput, didDrop sampleBuffer: CMSampleBuffer, from connection: AVCaptureConnection) {
        let reason = CMGetAttachment(sampleBuffer, key: kCMSampleBufferAttachmentKey_DroppedFrameReason, attachmentModeOut: nil) as? String
        let reasons: [String: BodyStats.Drop] = [
            kCMSampleBufferDroppedFrameReason_FrameWasLate as String: .late,
            kCMSampleBufferDroppedFrameReason_OutOfBuffers as String: .outOfBuffers,
            kCMSampleBufferDroppedFrameReason_Discontinuity as String: .discontinuity,
        ]
        let drop = reason.flatMap { reasons[$0] } ?? .other
        let t = now()
        with { $0.dropped(drop, now: t) }
    }

    private static func body(_ o: VNHumanBodyPoseObservation) -> TrackedBody {
        let points = (try? o.recognizedPoints(.all)) ?? [:]
        return TrackedBody(vision: joints.compactMap { name, joint in
            guard let p = points[name] else { return nil }
            return (joint, x: Double(p.location.x), y: Double(p.location.y), confidence: Double(p.confidence))
        })
    }

    /// The mask, read in place and shrunk to a grid, traced; the buffer itself goes nowhere.
    private static func outline(_ mask: CVPixelBuffer, points: Int) -> [BodyXY]? {
        CVPixelBufferLockBaseAddress(mask, .readOnly)
        defer { CVPixelBufferUnlockBaseAddress(mask, .readOnly) }
        guard let base = CVPixelBufferGetBaseAddress(mask) else { return nil }
        let grid = MaskGrid(
            mask: base.assumingMemoryBound(to: UInt8.self), width: CVPixelBufferGetWidth(mask), height: CVPixelBufferGetHeight(mask),
            bytesPerRow: CVPixelBufferGetBytesPerRow(mask)
        )
        // Less than 1% of the picture is noise, not a person.
        guard grid.coverage >= 0.01 else { return nil }
        let o = grid.outline(points: points)
        return o.isEmpty ? nil : o
    }
}

/// CADisplayLink keeps its target; this keeps it from keeping the tracker.
@MainActor
private final class BodyLinkTarget: NSObject {
    private weak var tracker: BodyTracker?

    init(_ tracker: BodyTracker) {
        self.tracker = tracker
    }

    @objc func tick() {
        tracker?.flush()
    }
}
