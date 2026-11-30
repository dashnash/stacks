import AudioToolbox
@preconcurrency import AVFoundation
import BodySpikeCore
import SwiftUI
import UIKit

enum Plan: String, CaseIterable {
    case set = "Set of 3 (3 × 60 s)", one = "One run (60 s)", heat = "Heat (10 min)", masks = "Mask check (2 × 20 s)"
}

enum Phase: Equatable {
    case idle
    case countdown(Int, String)
    case running(Int, String)
}

@MainActor
final class Model: ObservableObject {
    @Published var cameraName = "front"
    @Published var framing = Framing.full
    @Published var work = Work.both
    @Published var quality = "balanced"
    @Published var condition = "normal"
    @Published var plan = Plan.set
    @Published var showSkeleton = true
    @Published var showOutline = true
    @Published var frame = LiveFrame()
    @Published var live: RunSummary?
    @Published var phase = Phase.idle
    @Published var thermal = "unknown"
    @Published var message: String?
    @Published private(set) var rows = UserDefaults.standard.stringArray(forKey: "rows") ?? []
    @Published private(set) var details = UserDefaults.standard.stringArray(forKey: "details") ?? []

    let camera = Camera()
    let previewLayer = AVCaptureVideoPreviewLayer()
    private var coordinator: AVCaptureDevice.RotationCoordinator?
    private var observations: [NSKeyValueObservation] = []
    private var task: Task<Void, Never>?
    private var stopReason = "stopped"
    private var opened = false

    init() {
        previewLayer.session = camera.session
        previewLayer.videoGravity = .resizeAspectFill
        camera.onFrame = { [weak self] f in MainActor.assumeIsolated { self?.frame = f } }
        camera.onLive = { [weak self] s in
            MainActor.assumeIsolated {
                self?.live = s
                self?.thermal = Model.thermalState()
            }
        }
        thermal = Model.thermalState()
        let center = NotificationCenter.default
        center.addObserver(forName: AVCaptureSession.wasInterruptedNotification, object: nil, queue: .main) { [weak self] _ in
            MainActor.assumeIsolated { self?.stop("camera interrupted") }
        }
        center.addObserver(forName: AVCaptureSession.runtimeErrorNotification, object: nil, queue: .main) { [weak self] _ in
            MainActor.assumeIsolated { self?.stop("camera error") }
        }
        center.addObserver(forName: UIApplication.willResignActiveNotification, object: nil, queue: .main) { [weak self] _ in
            MainActor.assumeIsolated { self?.stop("left the app") }
        }
    }

    var busy: Bool { phase != .idle }

    func open() async {
        UIApplication.shared.isIdleTimerDisabled = true
        guard await AVCaptureDevice.requestAccess(for: .video) else {
            message = "Camera access is off: turn it on in Settings > Body Spike"
            return
        }
        // The front camera must not crop and follow the player.
        AVCaptureDevice.centerStageControlMode = .app
        AVCaptureDevice.isCenterStageEnabled = false
        opened = true
        await openCamera()
    }

    func openCamera() async {
        guard opened else { return }
        guard let device = AVCaptureDevice.default(.builtInWideAngleCamera, for: .video, position: cameraName == "front" ? .front : .back) else {
            message = "This phone has no \(cameraName) camera"
            return
        }
        do {
            try await camera.open(device)
        } catch {
            message = error.localizedDescription
            return
        }
        follow(device)
        apply()
    }

    /// Keeps the preview level, and tells the camera how far to turn the picture for Vision.
    private func follow(_ device: AVCaptureDevice) {
        let c = AVCaptureDevice.RotationCoordinator(device: device, previewLayer: previewLayer)
        coordinator = c
        observations = [
            c.observe(\.videoRotationAngleForHorizonLevelCapture, options: [.initial, .new]) { [weak self] c, _ in
                let angle = c.videoRotationAngleForHorizonLevelCapture
                MainActor.assumeIsolated { self?.camera.setCaptureAngle(angle) }
            },
            c.observe(\.videoRotationAngleForHorizonLevelPreview, options: [.initial, .new]) { [weak self] c, _ in
                let angle = c.videoRotationAngleForHorizonLevelPreview
                MainActor.assumeIsolated {
                    guard let connection = self?.previewLayer.connection, connection.isVideoRotationAngleSupported(angle) else { return }
                    connection.videoRotationAngle = angle
                }
            },
        ]
    }

    func apply() {
        guard !busy else { return }
        camera.apply(spec(work, quality, 0))
    }

    private func spec(_ work: Work, _ quality: String, _ seconds: Double) -> RunSpec {
        RunSpec(work: work, camera: cameraName, framing: framing, condition: condition, quality: quality, seconds: seconds)
    }

    // MARK: Runs

    func start() {
        guard !busy else { return }
        let specs: [RunSpec]
        switch plan {
        case .set: specs = [.pose, .outline, .both].map { spec($0, quality, 60) }
        case .one: specs = [spec(work, quality, 60)]
        case .heat: specs = [spec(.both, quality, 600)]
        case .masks: specs = ["fast", "accurate"].map { spec(.outline, $0, 20) }
        }
        stopReason = "stopped"
        phase = .countdown(10, specs[0].label)
        task = Task { await run(specs) }
    }

    func stop(_ reason: String = "stopped") {
        guard let task else { return }
        stopReason = reason
        task.cancel()
    }

    private func run(_ specs: [RunSpec]) async {
        defer {
            phase = .idle
            task = nil
            apply()
        }
        for (i, spec) in specs.enumerated() {
            // Runs before it is recorded, so loading a model isn't timed.
            camera.apply(spec)
            do {
                for s in stride(from: i == 0 ? 10 : 5, to: 0, by: -1) {
                    phase = .countdown(s, spec.label)
                    if s <= 3 { AudioServicesPlaySystemSound(1057) }
                    try await Task.sleep(for: .seconds(1))
                }
            } catch {
                return
            }
            AudioServicesPlayAlertSound(1117)
            camera.begin(spec)
            camera.thermal(Model.thermalState())
            let clock = ContinuousClock()
            let began = clock.now
            var note = ""
            do {
                var left = Int(spec.seconds)
                while left > 0 {
                    phase = .running(left, spec.label)
                    left -= 1
                    try await clock.sleep(until: began.advanced(by: .seconds(Int(spec.seconds) - left)))
                    thermal = Model.thermalState()
                    camera.thermal(thermal)
                }
            } catch {
                note = stopReason
            }
            if let summary = await camera.end() { save(summary, note) }
            AudioServicesPlayAlertSound(1118)
            if !note.isEmpty { return }
        }
    }

    private func save(_ summary: RunSummary, _ note: String) {
        rows.append(summary.row(note: note))
        details.append(summary.details() + "\nlow power mode \(ProcessInfo.processInfo.isLowPowerModeEnabled ? "on" : "off")" + (note.isEmpty ? "" : "\ncut short: \(note)"))
        store()
    }

    /// Text only, so a crash doesn't lose the runs.
    private func store() {
        UserDefaults.standard.set(rows, forKey: "rows")
        UserDefaults.standard.set(details, forKey: "details")
    }

    func clear() {
        rows = []
        details = []
        store()
    }

    func reportText() -> String {
        let version = Bundle.main.object(forInfoDictionaryKey: "CFBundleShortVersionString") as? String ?? "?"
        return report(
            device: Model.hardware(), system: UIDevice.current.systemVersion, app: version,
            runs: zip(rows, details).map { (row: $0, details: $1) }
        )
    }

    nonisolated static func thermalState() -> String {
        switch ProcessInfo.processInfo.thermalState {
        case .nominal: return "nominal"
        case .fair: return "fair"
        case .serious: return "serious"
        case .critical: return "critical"
        @unknown default: return "unknown"
        }
    }

    /// The hardware model ("iPhone17,1"), never the phone's name.
    private static func hardware() -> String {
        var info = utsname()
        uname(&info)
        return withUnsafeBytes(of: &info.machine) { raw in
            String(decoding: raw.prefix { $0 != 0 }, as: UTF8.self)
        }
    }
}
