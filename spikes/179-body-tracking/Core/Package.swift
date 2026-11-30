// swift-tools-version:5.9
import PackageDescription

// The spike's maths: joints, angles, outline tracing, run statistics and the text report.
// Foundation only, so it builds and tests on Linux, as native/ios/Core does.
let package = Package(
    name: "BodySpikeCore",
    platforms: [.iOS(.v17), .macOS(.v13)],
    products: [.library(name: "BodySpikeCore", targets: ["BodySpikeCore"])],
    targets: [
        .target(name: "BodySpikeCore"),
        .testTarget(name: "BodySpikeCoreTests", dependencies: ["BodySpikeCore"]),
    ]
)
