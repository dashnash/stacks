import AVFoundation
import StacksShellCore
import UIKit

/// What the phone shows while `body.start` runs: the front camera's picture, mirrored like a
/// mirror, with the followed skeleton and outline drawn over it, the framing line, "Tracking" or
/// "Can't see you", and Stop. There is no hidden mode: while tracking runs, the picture is on
/// screen. `full` covers the screen (presented over it, so the page keeps running underneath);
/// `inset` is a small view at the bottom left, the page usable around it.
@MainActor
final class BodyPreview: UIView {
    private let start: BodyKit.Start
    private let onStop: () -> Void
    private let picture: PictureView
    private let bones = CAShapeLayer()
    private let dots = CAShapeLayer()
    private let outline = CAShapeLayer()
    private let line = UILabel()
    private let status = UILabel()
    private var controller: UIViewController?
    private var lastTracked: Bool?
    /// What the page should keep clear at the bottom (`--stacks-native-body-inset`), once the inset shows.
    private(set) var insetHeight: CGFloat?

    static let margin: CGFloat = 12

    init(session: AVCaptureSession, start: BodyKit.Start, onStop: @escaping () -> Void) {
        self.start = start
        self.onStop = onStop
        picture = PictureView(session: session)
        super.init(frame: .zero)
        backgroundColor = .black
        clipsToBounds = true
        picture.translatesAutoresizingMaskIntoConstraints = false
        addSubview(picture)

        outline.fillColor = UIColor.systemCyan.withAlphaComponent(0.15).cgColor
        outline.strokeColor = UIColor.systemCyan.cgColor
        outline.lineWidth = 2
        bones.strokeColor = UIColor.white.cgColor
        bones.fillColor = nil
        bones.lineCap = .round
        dots.fillColor = UIColor.systemGreen.cgColor
        for l in [outline, bones, dots] { layer.addSublayer(l) }

        let inset = start.preview == .inset
        bones.lineWidth = inset ? 2 : 4
        line.text = start.framingLine
        status.text = "Starting the camera…"
        for label in [line, status] {
            label.textColor = .white
            label.textAlignment = .center
            label.numberOfLines = inset ? 2 : 0
            label.font = .preferredFont(forTextStyle: inset ? .caption2 : (label === line ? .title2 : .title3))
            label.adjustsFontForContentSizeCategory = true
            label.shadowColor = .black
            label.shadowOffset = CGSize(width: 0, height: 1)
            label.translatesAutoresizingMaskIntoConstraints = false
            addSubview(label)
        }

        var config = UIButton.Configuration.filled()
        config.baseBackgroundColor = .black.withAlphaComponent(0.6)
        config.baseForegroundColor = .white
        config.cornerStyle = .capsule
        if inset {
            config.image = UIImage(systemName: "xmark")
        } else {
            config.title = "Stop"
        }
        let stop = UIButton(configuration: config, primaryAction: UIAction { [weak self] _ in self?.onStop() })
        stop.accessibilityLabel = "Stop body tracking"
        stop.translatesAutoresizingMaskIntoConstraints = false
        addSubview(stop)

        let safe = safeAreaLayoutGuide
        NSLayoutConstraint.activate([
            picture.topAnchor.constraint(equalTo: topAnchor),
            picture.bottomAnchor.constraint(equalTo: bottomAnchor),
            picture.leadingAnchor.constraint(equalTo: leadingAnchor),
            picture.trailingAnchor.constraint(equalTo: trailingAnchor),
            line.topAnchor.constraint(equalTo: safe.topAnchor, constant: inset ? 4 : 16),
            line.leadingAnchor.constraint(equalTo: safe.leadingAnchor, constant: inset ? 6 : 16),
            line.trailingAnchor.constraint(equalTo: safe.trailingAnchor, constant: inset ? -6 : -16),
            status.leadingAnchor.constraint(equalTo: safe.leadingAnchor, constant: 6),
            status.trailingAnchor.constraint(equalTo: safe.trailingAnchor, constant: -6),
            status.bottomAnchor.constraint(equalTo: stop.topAnchor, constant: inset ? -2 : -12),
            stop.centerXAnchor.constraint(equalTo: safe.centerXAnchor),
            stop.bottomAnchor.constraint(equalTo: safe.bottomAnchor, constant: inset ? -4 : -16),
            stop.heightAnchor.constraint(greaterThanOrEqualToConstant: inset ? 32 : 44),
            stop.widthAnchor.constraint(greaterThanOrEqualToConstant: inset ? 32 : 120),
        ])
        isAccessibilityElement = false
        accessibilityLabel = "Camera view for body tracking"
    }

    @available(*, unavailable)
    required init?(coder: NSCoder) {
        fatalError("init(coder:) is not used")
    }

    /// The inset's size: a third of the screen's width, 9:16.
    private static func insetSize(in bounds: CGRect) -> CGSize {
        let w = (min(bounds.width, bounds.height) / 3).rounded()
        return CGSize(width: w, height: (w * 16 / 9).rounded())
    }

    func show(on presenter: UIViewController) {
        if start.preview == .inset {
            guard let host = presenter.view else { return }
            let size = Self.insetSize(in: host.bounds)
            insetHeight = size.height + 2 * Self.margin
            layer.cornerRadius = 12
            layer.borderColor = UIColor.white.withAlphaComponent(0.7).cgColor
            layer.borderWidth = 1
            translatesAutoresizingMaskIntoConstraints = false
            host.addSubview(self)
            NSLayoutConstraint.activate([
                leadingAnchor.constraint(equalTo: host.safeAreaLayoutGuide.leadingAnchor, constant: Self.margin),
                bottomAnchor.constraint(equalTo: host.safeAreaLayoutGuide.bottomAnchor, constant: -Self.margin),
                widthAnchor.constraint(equalToConstant: size.width),
                heightAnchor.constraint(equalToConstant: size.height),
            ])
        } else {
            let vc = UIViewController()
            vc.modalPresentationStyle = .overFullScreen // the page stays in the window, and keeps running
            vc.view = self
            controller = vc
            presenter.present(vc, animated: true)
        }
    }

    func hide() {
        if let controller {
            controller.presentingViewController?.dismiss(animated: true)
            self.controller = nil
        } else {
            removeFromSuperview()
        }
    }

    /// The newest frame: joints and outline in picture fractions (unmirrored), drawn mirrored.
    func draw(_ d: BodyDrawing) {
        let rect = picture.frame
        guard rect.width > 0 else { return }
        let w = Double(BodyKit.size.w), h = Double(BodyKit.size.h)
        let scale = max(Double(rect.width) / w, Double(rect.height) / h)
        let ox = (Double(rect.width) - w * scale) / 2 + Double(rect.minX)
        let oy = (Double(rect.height) - h * scale) / 2 + Double(rect.minY)
        func at(_ p: BodyXY) -> CGPoint {
            CGPoint(x: (1 - p.x) * w * scale + ox, y: p.y * h * scale + oy) // mirrored, like the picture
        }
        CATransaction.begin()
        CATransaction.setDisableActions(true)
        let o = UIBezierPath()
        if let first = d.outline.first {
            o.move(to: at(first))
            for p in d.outline.dropFirst() { o.addLine(to: at(p)) }
            o.close()
        }
        outline.path = o.cgPath
        let b = UIBezierPath()
        for (a, c) in Self.boneList {
            guard let p = d.joints[a], let q = d.joints[c] else { continue }
            b.move(to: at(p))
            b.addLine(to: at(q))
        }
        bones.path = b.cgPath
        let r: CGFloat = start.preview == .inset ? 2.5 : 5
        let j = UIBezierPath()
        for p in d.joints.values {
            j.append(UIBezierPath(ovalIn: CGRect(x: at(p).x - r, y: at(p).y - r, width: 2 * r, height: 2 * r)))
        }
        dots.path = j.cgPath
        // Lost tracking: fade the skeleton rather than guess.
        bones.opacity = d.tracked ? 1 : 0.35
        dots.opacity = d.tracked ? 1 : 0.35
        CATransaction.commit()
        if lastTracked != d.tracked {
            lastTracked = d.tracked
            status.text = d.tracked ? "Tracking" : "Can't see you"
        }
    }

    private static let boneList: [(BodyJoint, BodyJoint)] = [
        (.leftEar, .leftEye), (.leftEye, .nose), (.nose, .rightEye), (.rightEye, .rightEar),
        (.nose, .neck), (.neck, .leftShoulder), (.neck, .rightShoulder),
        (.leftShoulder, .leftElbow), (.leftElbow, .leftWrist), (.rightShoulder, .rightElbow), (.rightElbow, .rightWrist),
        (.neck, .root), (.root, .leftHip), (.root, .rightHip),
        (.leftHip, .leftKnee), (.leftKnee, .leftAnkle), (.rightHip, .rightKnee), (.rightKnee, .rightAnkle),
    ]
}

/// The front camera's live picture: upright, and mirrored (the preview layer's default for the
/// front camera), so the player sees themselves as in a mirror. Display only: no frame is read.
private final class PictureView: UIView {
    override class var layerClass: AnyClass { AVCaptureVideoPreviewLayer.self }

    init(session: AVCaptureSession) {
        super.init(frame: .zero)
        let preview = layer as! AVCaptureVideoPreviewLayer
        preview.session = session
        preview.videoGravity = .resizeAspectFill
        if let connection = preview.connection {
            if connection.isVideoRotationAngleSupported(90) { connection.videoRotationAngle = 90 }
            if connection.isVideoMirroringSupported {
                connection.automaticallyAdjustsVideoMirroring = false
                connection.isVideoMirrored = true
            }
        }
    }

    @available(*, unavailable)
    required init?(coder: NSCoder) {
        fatalError("init(coder:) is not used")
    }
}
