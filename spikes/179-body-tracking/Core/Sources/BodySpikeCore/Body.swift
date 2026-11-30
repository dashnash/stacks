import Foundation

/// A point in the upright, unmirrored image: 0-1, origin top left, y down.
public struct Point: Equatable, Sendable {
    public var x: Double
    public var y: Double

    public init(_ x: Double, _ y: Double) {
        self.x = x
        self.y = y
    }
}

/// The 19 joints of Vision's 2D body pose, by the names of `VNHumanBodyPoseObservation.JointName`.
public enum Joint: String, CaseIterable, Sendable {
    case nose, leftEye, rightEye, leftEar, rightEar, neck
    case leftShoulder, rightShoulder, leftElbow, rightElbow, leftWrist, rightWrist
    case root, leftHip, rightHip, leftKnee, rightKnee, leftAnkle, rightAnkle

    public var isLeft: Bool { rawValue.hasPrefix("left") }
    public var isRight: Bool { rawValue.hasPrefix("right") }
}

public struct TrackedBody: Equatable, Sendable {
    public struct Seen: Equatable, Sendable {
        public var point: Point
        public var confidence: Double

        public init(_ point: Point, _ confidence: Double) {
            self.point = point
            self.confidence = confidence
        }
    }

    public var joints: [Joint: Seen]

    public init(_ joints: [Joint: Seen]) {
        self.joints = joints
    }

    /// A joint counts as seen at or above this confidence.
    public static let threshold = 0.3

    public func point(_ joint: Joint) -> Point? {
        guard let seen = joints[joint], seen.confidence >= TrackedBody.threshold else { return nil }
        return seen.point
    }

    public var seenCount: Int { joints.values.filter { $0.confidence >= TrackedBody.threshold }.count }

    /// Area of the box round the joints that are seen: how big the person is in the picture.
    public var area: Double {
        guard let b = box else { return 0 }
        return (b.max.x - b.min.x) * (b.max.y - b.min.y)
    }

    public var centre: Point? {
        guard let b = box else { return nil }
        return Point((b.min.x + b.max.x) / 2, (b.min.y + b.max.y) / 2)
    }

    private var box: (min: Point, max: Point)? {
        let points = Joint.allCases.compactMap { point($0) }
        guard let x0 = points.map(\.x).min(), let x1 = points.map(\.x).max(),
              let y0 = points.map(\.y).min(), let y1 = points.map(\.y).max() else { return nil }
        return (Point(x0, y0), Point(x1, y1))
    }

    /// Vision gives one body per person and no identity: the spike follows the biggest.
    public static func biggest(_ bodies: [TrackedBody]) -> TrackedBody? {
        bodies.max { $0.area < $1.area }
    }

    public static let bones: [(Joint, Joint)] = [
        (.leftEar, .leftEye), (.leftEye, .nose), (.nose, .rightEye), (.rightEye, .rightEar),
        (.nose, .neck), (.neck, .leftShoulder), (.neck, .rightShoulder),
        (.leftShoulder, .leftElbow), (.leftElbow, .leftWrist),
        (.rightShoulder, .rightElbow), (.rightElbow, .rightWrist),
        (.neck, .root), (.root, .leftHip), (.root, .rightHip),
        (.leftHip, .leftKnee), (.leftKnee, .leftAnkle),
        (.rightHip, .rightKnee), (.rightKnee, .rightAnkle),
    ]

    /// Angle at `b` between `a` and `c`, 0-180 degrees, or nil if a joint isn't seen. `aspect` is the
    /// image's width over its height: normalised coordinates are stretched until it is applied.
    public func angle(_ a: Joint, _ b: Joint, _ c: Joint, aspect: Double) -> Double? {
        guard let a = point(a), let b = point(b), let c = point(c) else { return nil }
        let u = Point((a.x - b.x) * aspect, a.y - b.y)
        let v = Point((c.x - b.x) * aspect, c.y - b.y)
        let lengths = (u.x * u.x + u.y * u.y).squareRoot() * (v.x * v.x + v.y * v.y).squareRoot()
        guard lengths > 1e-12 else { return nil }
        return acos(max(-1, min(1, (u.x * v.x + u.y * v.y) / lengths))) * 180 / .pi
    }
}

/// Full body (standing) or upper body (seated).
public enum Framing: String, CaseIterable, Sendable {
    case full, upper

    /// The joints a pose needs. The head is left out of both, and the hips out of a seated one.
    public var required: [Joint] {
        let arms: [Joint] = [.leftShoulder, .rightShoulder, .leftElbow, .rightElbow, .leftWrist, .rightWrist]
        return self == .upper ? arms : arms + [.leftHip, .rightHip, .leftKnee, .rightKnee, .leftAnkle, .rightAnkle]
    }

    /// Three quarters of the required joints: a frame with fewer isn't a tracked one.
    public var needed: Int { Int((Double(required.count) * 0.75).rounded(.up)) }
}

/// Where an image point lands in a view that shows the image `.resizeAspectFill`.
public func aspectFill(_ p: Point, image: (w: Double, h: Double), view: (w: Double, h: Double), mirrored: Bool) -> Point {
    guard image.w > 0, image.h > 0 else { return Point(0, 0) }
    let scale = max(view.w / image.w, view.h / image.h)
    let x = (mirrored ? 1 - p.x : p.x) * image.w * scale + (view.w - image.w * scale) / 2
    let y = p.y * image.h * scale + (view.h - image.h * scale) / 2
    return Point(x, y)
}
