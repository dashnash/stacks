import AVFoundation
import BodySpikeCore
import SwiftUI
import UIKit

struct SpikeView: View {
    @ObservedObject var model: Model
    @State private var confirmClear = false

    var body: some View {
        ZStack {
            CameraPreview(layer: model.previewLayer).ignoresSafeArea()
            Overlay(frame: model.frame, skeleton: model.showSkeleton, outline: model.showOutline)
                .ignoresSafeArea()
                .allowsHitTesting(false)
            VStack(spacing: 8) {
                stats
                Spacer()
                switch model.phase {
                case .idle: controls
                case let .countdown(s, label): progress("Starts in \(s)", label)
                case let .running(s, label): progress("\(s) s left", label)
                }
            }
            .padding(12)
        }
        .alert("Body Spike", isPresented: Binding(get: { model.message != nil }, set: { if !$0 { model.message = nil } })) {
            Button("OK") { model.message = nil }
        } message: {
            Text(model.message ?? "")
        }
        .confirmationDialog("Delete every recorded run?", isPresented: $confirmClear, titleVisibility: .visible) {
            Button("Delete", role: .destructive) { model.clear() }
        }
    }

    private var stats: some View {
        VStack(alignment: .leading, spacing: 2) {
            if let s = model.live {
                let drops = s.drops.values.reduce(0, +)
                Text("capture \(one(s.captureRate))/s  tracked \(one(s.trackedRate))/s  dropped \(drops)")
                Text("latency p50 \(one(s.latencyP50))  p95 \(one(s.latencyP95)) ms  Vision \(one(s.visionP50)) ms")
                Text("people \(model.frame.people)  joints \(model.frame.body?.seenCount ?? 0)/19  outline \(model.frame.outline.count) points")
            }
            Text("elbows L \(angle(.leftShoulder, .leftElbow, .leftWrist)) R \(angle(.rightShoulder, .rightElbow, .rightWrist))  thermal \(model.thermal)")
            if let hand = raised { Text(hand).bold() }
        }
        .font(.system(.footnote, design: .monospaced))
        .frame(maxWidth: .infinity, alignment: .leading)
        .padding(8)
        .background(.black.opacity(0.6), in: RoundedRectangle(cornerRadius: 8))
    }

    /// The device check for left and right: what Vision calls the hand you hold up.
    private var raised: String? {
        guard let b = model.frame.body else { return nil }
        func up(_ wrist: BodySpikeCore.Joint, _ shoulder: BodySpikeCore.Joint) -> Bool {
            guard let w = b.point(wrist), let s = b.point(shoulder) else { return false }
            return w.y < s.y
        }
        switch (up(.leftWrist, .leftShoulder), up(.rightWrist, .rightShoulder)) {
        case (true, true): return "Vision: both hands up"
        case (true, false): return "Vision: LEFT hand up"
        case (false, true): return "Vision: RIGHT hand up"
        default: return nil
        }
    }

    private var controls: some View {
        VStack(spacing: 8) {
            HStack {
                Toggle("Skeleton", isOn: $model.showSkeleton)
                Toggle("Outline", isOn: $model.showOutline)
            }
            Picker("Camera", selection: $model.cameraName) {
                ForEach(["front", "back"], id: \.self) { Text($0) }
            }
            .onChange(of: model.cameraName) { Task { await model.openCamera() } }
            Picker("Body", selection: $model.framing) {
                Text("full (standing)").tag(Framing.full)
                Text("upper (seated)").tag(Framing.upper)
            }
            .onChange(of: model.framing) { model.apply() }
            Picker("Condition", selection: $model.condition) {
                ForEach(["normal", "dim light", "second person"], id: \.self) { Text($0) }
            }
            Picker("Work", selection: $model.work) {
                ForEach(Work.allCases, id: \.self) { Text($0.label) }
            }
            .onChange(of: model.work) { model.apply() }
            HStack {
                Picker("Mask", selection: $model.quality) {
                    ForEach(["fast", "balanced", "accurate"], id: \.self) { Text("mask: \($0)") }
                }
                .onChange(of: model.quality) { model.apply() }
                Picker("Plan", selection: $model.plan) {
                    ForEach(Plan.allCases, id: \.self) { Text($0.rawValue) }
                }
            }
            .pickerStyle(.menu)
            Button { model.start() } label: { Text("Start").frame(maxWidth: .infinity) }
                .buttonStyle(.borderedProminent)
            HStack {
                Text("\(model.rows.count) runs")
                Spacer()
                Button("Copy") {
                    UIPasteboard.general.string = model.reportText()
                    model.message = "Copied \(model.rows.count) runs: paste them on the issue"
                }
                ShareLink("Share", item: model.reportText())
                Button("Delete", role: .destructive) { confirmClear = true }
            }
            .disabled(model.rows.isEmpty)
        }
        .pickerStyle(.segmented)
        .padding(10)
        .background(.black.opacity(0.7), in: RoundedRectangle(cornerRadius: 12))
    }

    private func progress(_ title: String, _ label: String) -> some View {
        VStack(spacing: 8) {
            Text(title).font(.system(size: 44, weight: .bold, design: .rounded)).monospacedDigit()
            Text(label)
            Button("Stop", role: .destructive) { model.stop() }.buttonStyle(.borderedProminent)
        }
        .frame(maxWidth: .infinity)
        .padding(12)
        .background(.black.opacity(0.6), in: RoundedRectangle(cornerRadius: 12))
    }

    private func one(_ v: Double?) -> String { v.map { String(format: "%.1f", $0) } ?? "-" }

    private func angle(_ a: BodySpikeCore.Joint, _ b: BodySpikeCore.Joint, _ c: BodySpikeCore.Joint) -> String {
        let image = model.frame.image
        return model.frame.body?.angle(a, b, c, aspect: image.w / image.h).map { String(format: "%.0f°", $0) } ?? "-"
    }
}

/// Left joints are green and right ones orange: Vision's names, so a wrong left/right shows.
struct Overlay: View {
    let frame: LiveFrame
    let skeleton: Bool
    let outline: Bool

    var body: some View {
        Canvas { context, size in
            func at(_ p: Point) -> CGPoint {
                let q = aspectFill(p, image: frame.image, view: (w: Double(size.width), h: Double(size.height)), mirrored: frame.mirrored)
                return CGPoint(x: q.x, y: q.y)
            }
            if outline, let first = frame.outline.first {
                var path = Path()
                path.move(to: at(first))
                for p in frame.outline.dropFirst() { path.addLine(to: at(p)) }
                path.closeSubpath()
                context.stroke(path, with: .color(.cyan), lineWidth: 3)
            }
            if skeleton, let body = frame.body {
                for (a, b) in TrackedBody.bones {
                    guard let p = body.point(a), let q = body.point(b) else { continue }
                    var path = Path()
                    path.move(to: at(p))
                    path.addLine(to: at(q))
                    context.stroke(path, with: .color(.white), lineWidth: 4)
                }
                for joint in BodySpikeCore.Joint.allCases {
                    guard let p = body.point(joint) else { continue }
                    let c = at(p)
                    let color: Color = joint.isLeft ? .green : joint.isRight ? .orange : .white
                    context.fill(Path(ellipseIn: CGRect(x: c.x - 6, y: c.y - 6, width: 12, height: 12)), with: .color(color))
                }
            }
        }
    }
}

struct CameraPreview: UIViewRepresentable {
    let layer: AVCaptureVideoPreviewLayer

    func makeUIView(context: Context) -> LayerView {
        let view = LayerView()
        view.backgroundColor = .black
        view.preview = layer
        view.layer.addSublayer(layer)
        return view
    }

    func updateUIView(_ view: LayerView, context: Context) {}

    final class LayerView: UIView {
        var preview: CALayer?

        override func layoutSubviews() {
            super.layoutSubviews()
            CATransaction.begin()
            CATransaction.setDisableActions(true)
            preview?.frame = bounds
            CATransaction.commit()
        }
    }
}
