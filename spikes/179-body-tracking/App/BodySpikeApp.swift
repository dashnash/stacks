import SwiftUI

@main
struct BodySpikeApp: App {
    @StateObject private var model = Model()

    var body: some Scene {
        WindowGroup {
            SpikeView(model: model)
                .preferredColorScheme(.dark)
                .task { await model.open() }
        }
    }
}
