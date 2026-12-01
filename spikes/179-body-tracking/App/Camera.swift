@preconcurrency import AVFoundation
import BodySpikeCore
import Vision

/// One processed frame, for the screen.
struct LiveFrame: Sendable {
    var body: TrackedBody?
    var outline: [Point] = []
    var people = 0
    var image: (w: Double, h: Double) = (720, 1280)
    var mirrored = false
    var latencyMs = 0.0
}

/// The camera and the Vision requests. Nothing here keeps, writes or sends a picture.
/// Session changes happen on `sessionQueue`; everything under "frameQueue only" on `frameQueue`.
final class Camera: NSObject, @unchecked Sendable {
    let session = AVCaptureSession()
    private let sessionQueue = DispatchQueue(label: "spike.session")
    private let frameQueue = DispatchQueue(label: "spike.frames", qos: .userInteractive)
    private let output = AVCaptureVideoDataOutput()

    /// Called on the main queue.
    var onFrame: ((LiveFrame) -> Void)?
    var onLive: ((RunSummary) -> Void)?

    // frameQueue only
    private var clock: CMClock = CMClockGetHostTimeClock()
    private var captureAngle: CGFloat = 90
    private var front = true
    private var spec = RunSpec(work: .both, camera: "front", framing: .full, condition: "normal", quality: "balanced", seconds: 0)
    private var handler = VNSequenceRequestHandler()
    private var pose = VNDetectHumanBodyPoseRequest()
    private var segmentation = VNGeneratePersonSegmentationRequest()
    private var run: (recorder: RunRecorder, start: Double)?
    private var live: (recorder: RunRecorder, start: Double)?
    private var deviceFacts = ""
    private var bufferFacts = ""
    private var maskFacts = ""

    private static let joints: [(VNHumanBodyPoseObservation.JointName, BodySpikeCore.Joint)] = [
        (.nose, .nose), (.leftEye, .leftEye), (.rightEye, .rightEye), (.leftEar, .leftEar), (.rightEar, .rightEar), (.neck, .neck),
        (.leftShoulder, .leftShoulder), (.rightShoulder, .rightShoulder), (.leftElbow, .leftElbow), (.rightElbow, .rightElbow),
        (.leftWrist, .leftWrist), (.rightWrist, .rightWrist), (.root, .root), (.leftHip, .leftHip), (.rightHip, .rightHip),
        (.leftKnee, .leftKnee), (.rightKnee, .rightKnee), (.leftAnkle, .leftAnkle), (.rightAnkle, .rightAnkle),
    ]

    // MARK: Session

    /// Opens the camera at 1280x720 and up to 30 frames/s, and starts it. Throws a message to show.
    func open(_ device: AVCaptureDevice) async throws {
        try await withCheckedThrowingContinuation { (c: CheckedContinuation<Void, Error>) in
            sessionQueue.async {
                do {
                    try self.configure(device)
                    if !self.session.isRunning { self.session.startRunning() }
                    let clock = self.session.synchronizationClock ?? CMClockGetHostTimeClock()
                    self.frameQueue.async {
                        self.clock = clock
                        self.reset()
                    }
                    c.resume()
                } catch {
                    c.resume(throwing: error)
                }
            }
        }
    }

    private func configure(_ device: AVCaptureDevice) throws {
        session.beginConfiguration()
        defer { session.commitConfiguration() }
        for input in session.inputs { session.removeInput(input) }
        session.sessionPreset = .hd1280x720
        let input = try AVCaptureDeviceInput(device: device)
        guard session.canAddInput(input) else { throw SpikeError("The camera is busy") }
        session.addInput(input)
        if session.outputs.isEmpty {
            // Vision takes the camera's own bi-planar format; BGRA would cost a conversion (TN3121).
            output.videoSettings = [kCVPixelBufferPixelFormatTypeKey as String: kCVPixelFormatType_420YpCbCr8BiPlanarVideoRange]
            output.alwaysDiscardsLateVideoFrames = true
            output.setSampleBufferDelegate(self, queue: frameQueue)
            guard session.canAddOutput(output) else { throw SpikeError("The camera is busy") }
            session.addOutput(output)
        }
        if let connection = output.connection(with: .video) {
            // The joints are measured in the unmirrored picture; only the drawing is mirrored.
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
        let size = CMVideoFormatDescriptionGetDimensions(device.activeFormat.formatDescription)
        let facts = String(
            format: "camera: %@, format %dx%d, field of view %.0f degrees, fastest %.0f/s, slowest allowed %.0f/s, Center Stage %@",
            device.localizedName, size.width, size.height, device.activeFormat.videoFieldOfView,
            1 / max(device.activeVideoMinFrameDuration.seconds, 0.001), 1 / max(device.activeVideoMaxFrameDuration.seconds, 0.001),
            device.isCenterStageActive ? "on" : "off"
        )
        let isFront = device.position == .front
        frameQueue.async {
            self.front = isFront
            self.deviceFacts = facts
        }
    }

    /// The angle that makes the picture upright (from the rotation coordinator).
    func setCaptureAngle(_ angle: CGFloat) {
        frameQueue.async { self.captureAngle = angle }
    }

    // MARK: Runs

    /// What to run from the next frame on. Starts the requests afresh: segmentation keeps state.
    func apply(_ spec: RunSpec) {
        frameQueue.async {
            self.spec = spec
            self.reset()
        }
    }

    func begin(_ spec: RunSpec) {
        frameQueue.async {
            self.spec = spec
            self.run = (RunRecorder(spec), self.now())
        }
    }

    func thermal(_ state: String) {
        frameQueue.async {
            guard let start = self.run?.start else { return }
            self.run?.recorder.thermal(state, t: self.now() - start)
        }
    }

    func end() async -> RunSummary? {
        await withCheckedContinuation { c in
            frameQueue.async {
                guard var run = self.run else { return c.resume(returning: nil) }
                self.run = nil
                run.recorder.facts = [self.deviceFacts, self.bufferFacts]
                    + (run.recorder.spec.work.outline ? [self.maskFacts] : [])
                    + (run.recorder.spec.work.pose ? ["pose request: revision \(self.pose.revision), \((try? self.pose.supportedJointNames)?.count ?? 0) joint names"] : [])
                c.resume(returning: run.recorder.summary(seconds: self.now() - run.start))
            }
        }
    }

    private func now() -> Double { CMClockGetTime(clock).seconds }

    private func reset() {
        handler = VNSequenceRequestHandler()
        pose = VNDetectHumanBodyPoseRequest()
        segmentation = VNGeneratePersonSegmentationRequest()
        segmentation.outputPixelFormat = kCVPixelFormatType_OneComponent8
        switch spec.quality {
        case "fast": segmentation.qualityLevel = .fast
        case "accurate": segmentation.qualityLevel = .accurate
        default: segmentation.qualityLevel = .balanced
        }
        maskFacts = "mask: none yet"
        live = nil
    }
}

struct SpikeError: LocalizedError {
    var errorDescription: String?
    init(_ message: String) { errorDescription = message }
}

// MARK: - Frames

extension Camera: AVCaptureVideoDataOutputSampleBufferDelegate {
    func captureOutput(_ output: AVCaptureOutput, didOutput sampleBuffer: CMSampleBuffer, from connection: AVCaptureConnection) {
        guard let pixels = CMSampleBufferGetImageBuffer(sampleBuffer) else { return }
        let captured = CMSampleBufferGetPresentationTimeStamp(sampleBuffer).seconds
        // The buffer may already be turned; Vision is told the rest, which costs no rotation of pixels.
        let angle = (Int((captureAngle - connection.videoRotationAngle).rounded()) % 360 + 360) % 360
        let orientation: CGImagePropertyOrientation
        switch angle {
        case 0: orientation = .up
        case 180: orientation = .down
        case 270: orientation = .left
        default: orientation = .right
        }
        let width = Double(CVPixelBufferGetWidth(pixels)), height = Double(CVPixelBufferGetHeight(pixels))
        let turned = angle == 90 || angle == 270
        bufferFacts = "buffer: \(Int(width))x\(Int(height)), turned \(angle) degrees for Vision, connection mirrored \(connection.isVideoMirrored)"

        var requests: [VNRequest] = []
        if spec.work.pose { requests.append(pose) }
        if spec.work.outline { requests.append(segmentation) }
        let visionStart = now()
        do {
            try handler.perform(requests, on: pixels, orientation: orientation)
        } catch {
            if let start = run?.start { run?.recorder.fail(t: captured - start) }
            return
        }
        let visionMs = (now() - visionStart) * 1000

        var frame = LiveFrame()
        frame.image = turned ? (height, width) : (width, height)
        frame.mirrored = front
        if spec.work.pose {
            let bodies = (pose.results ?? []).map(Camera.body)
            frame.people = bodies.count
            frame.body = TrackedBody.biggest(bodies)
        }
        var coverage: Double?
        if spec.work.outline, let mask = segmentation.results?.first?.pixelBuffer, let grid = maskGrid(mask) {
            coverage = grid.coverage
            frame.outline = grid.outline()
        }
        let done = now()
        frame.latencyMs = (done - captured) * 1000

        func sample(_ start: Double) -> FrameSample {
            FrameSample(
                t: captured - start, latencyMs: frame.latencyMs, visionMs: visionMs, people: frame.people, body: frame.body,
                coverage: coverage, outlinePoints: frame.outline.count
            )
        }
        if let start = run?.start { run?.recorder.add(sample(start)) }
        showLive(done, sample(captured))
        let shown = frame
        DispatchQueue.main.async { self.onFrame?(shown) }
    }

    func captureOutput(_ output: AVCaptureOutput, didDrop sampleBuffer: CMSampleBuffer, from connection: AVCaptureConnection) {
        let reason = CMGetAttachment(sampleBuffer, key: kCMSampleBufferAttachmentKey_DroppedFrameReason, attachmentModeOut: nil) as? String
        let reasons: [String: Drop] = [
            kCMSampleBufferDroppedFrameReason_FrameWasLate as String: Drop.late,
            kCMSampleBufferDroppedFrameReason_OutOfBuffers as String: Drop.outOfBuffers,
            kCMSampleBufferDroppedFrameReason_Discontinuity as String: Drop.discontinuity,
        ]
        let drop = reason.flatMap { reasons[$0] } ?? Drop.other
        if let start = run?.start { run?.recorder.drop(drop, t: now() - start) }
        if let start = live?.start { live?.recorder.drop(drop, t: now() - start) }
    }

    /// The stats panel's numbers, about once a second.
    private func showLive(_ now: Double, _ sample: FrameSample) {
        if live == nil { live = (RunRecorder(spec), now) }
        guard let start = live?.start else { return }
        live?.recorder.add(sample)
        guard now - start >= 1, let summary = live?.recorder.summary(seconds: now - start) else { return }
        live = (RunRecorder(spec), now)
        DispatchQueue.main.async { self.onLive?(summary) }
    }

    private static func body(_ o: VNHumanBodyPoseObservation) -> TrackedBody {
        let points = (try? o.recognizedPoints(.all)) ?? [:]
        var joints: [BodySpikeCore.Joint: TrackedBody.Seen] = [:]
        for (name, joint) in Camera.joints {
            // Vision's origin is the bottom left; confidence 0 means the point is invalid.
            guard let p = points[name], p.confidence > 0 else { continue }
            joints[joint] = TrackedBody.Seen(Point(Double(p.location.x), 1 - Double(p.location.y)), Double(p.confidence))
        }
        return TrackedBody(joints)
    }

    private func maskGrid(_ mask: CVPixelBuffer) -> MaskGrid? {
        CVPixelBufferLockBaseAddress(mask, .readOnly)
        defer { CVPixelBufferUnlockBaseAddress(mask, .readOnly) }
        guard let base = CVPixelBufferGetBaseAddress(mask) else { return nil }
        let w = CVPixelBufferGetWidth(mask), h = CVPixelBufferGetHeight(mask)
        maskFacts = "mask: \(spec.quality), \(w)x\(h)"
        return MaskGrid(
            mask: base.assumingMemoryBound(to: UInt8.self), width: w, height: h,
            bytesPerRow: CVPixelBufferGetBytesPerRow(mask)
        )
    }
}
