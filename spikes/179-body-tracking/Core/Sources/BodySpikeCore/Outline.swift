import Foundation

/// A person mask made small and binary, and the outline of its biggest blob.
public struct MaskGrid: Equatable, Sendable {
    public let width: Int
    public let height: Int
    public private(set) var on: [Bool]

    public init(width: Int, height: Int, on: [Bool]) {
        precondition(on.count == width * height)
        self.width = width
        self.height = height
        self.on = on
    }

    /// Samples an 8-bit mask at the middle of each cell; the long side becomes at most `longSide` cells.
    public init(mask: UnsafePointer<UInt8>, width w: Int, height h: Int, bytesPerRow: Int, longSide: Int = 128, threshold: UInt8 = 128) {
        let long = max(w, h)
        let cells = min(longSide, long)
        let gw = max(1, w * cells / max(1, long))
        let gh = max(1, h * cells / max(1, long))
        var on = [Bool](repeating: false, count: gw * gh)
        for y in 0..<gh {
            let row = min(h - 1, (2 * y + 1) * h / (2 * gh)) * bytesPerRow
            for x in 0..<gw {
                on[y * gw + x] = mask[row + min(w - 1, (2 * x + 1) * w / (2 * gw))] >= threshold
            }
        }
        self.init(width: gw, height: gh, on: on)
    }

    /// Share of the picture that is person, 0-1.
    public var coverage: Double {
        on.isEmpty ? 0 : Double(on.lazy.filter { $0 }.count) / Double(on.count)
    }

    /// The biggest 8-connected blob alone.
    func biggestBlob() -> MaskGrid? {
        var label = [Int](repeating: 0, count: on.count)
        var best = (label: 0, size: 0)
        var next = 0
        var stack: [Int] = []
        for start in on.indices where on[start] && label[start] == 0 {
            next += 1
            var size = 0
            label[start] = next
            stack.append(start)
            while let i = stack.popLast() {
                size += 1
                let x = i % width, y = i / width
                for ny in max(0, y - 1)...min(height - 1, y + 1) {
                    for nx in max(0, x - 1)...min(width - 1, x + 1) {
                        let n = ny * width + nx
                        if on[n], label[n] == 0 {
                            label[n] = next
                            stack.append(n)
                        }
                    }
                }
            }
            if size > best.size { best = (next, size) }
        }
        guard best.size > 0 else { return nil }
        return MaskGrid(width: width, height: height, on: label.map { $0 == best.label })
    }

    /// The boundary cells of the biggest blob, clockwise on screen (Moore neighbour tracing). A blob
    /// with a single cell gives that cell.
    func boundary() -> [(x: Int, y: Int)] {
        guard let blob = biggestBlob(), let first = blob.on.firstIndex(of: true) else { return [] }
        // Clockwise with y down, from east.
        let dirs = [(1, 0), (1, 1), (0, 1), (-1, 1), (-1, 0), (-1, -1), (0, -1), (1, -1)]
        func isOn(_ x: Int, _ y: Int) -> Bool {
            x >= 0 && y >= 0 && x < width && y < height && blob.on[y * width + x]
        }
        let start = (x: first % width, y: first / width)
        var p = start
        var back = 4 // came from the west: the raster scan's first cell has nothing on its left
        var firstMove: Int?
        var path: [(x: Int, y: Int)] = []
        for _ in 0..<(8 * on.count + 8) {
            guard let d = (1...8).lazy.map({ (back + $0) % 8 }).first(where: { isOn(p.x + dirs[$0].0, p.y + dirs[$0].1) }) else {
                return [p]
            }
            if p == start {
                if let firstMove, firstMove == d { break }
                if firstMove == nil { firstMove = d }
            }
            path.append(p)
            let before = dirs[(d + 7) % 8]
            let next = (x: p.x + dirs[d].0, y: p.y + dirs[d].1)
            let toBack = (p.x + before.0 - next.x, p.y + before.1 - next.y)
            back = dirs.firstIndex { $0 == toBack } ?? 4
            p = next
        }
        return path
    }

    /// The outline as `count` points evenly spaced along it, in image coordinates.
    public func outline(points count: Int = 64) -> [Point] {
        let path = boundary().map { Point((Double($0.x) + 0.5) / Double(width), (Double($0.y) + 0.5) / Double(height)) }
        return path.count < 3 ? [] : resample(path, count)
    }
}

/// `count` points evenly spaced along a closed path.
public func resample(_ path: [Point], _ count: Int) -> [Point] {
    guard path.count > 1, count > 0 else { return path }
    var lengths: [Double] = []
    for i in path.indices {
        let a = path[i], b = path[(i + 1) % path.count]
        lengths.append(((b.x - a.x) * (b.x - a.x) + (b.y - a.y) * (b.y - a.y)).squareRoot())
    }
    let total = lengths.reduce(0, +)
    guard total > 0 else { return [path[0]] }
    var out: [Point] = []
    var i = 0
    var walked = 0.0
    for k in 0..<count {
        let target = total * Double(k) / Double(count)
        while i < path.count - 1, walked + lengths[i] < target {
            walked += lengths[i]
            i += 1
        }
        let a = path[i], b = path[(i + 1) % path.count]
        let f = lengths[i] > 0 ? (target - walked) / lengths[i] : 0
        out.append(Point(a.x + (b.x - a.x) * f, a.y + (b.y - a.y) * f))
    }
    return out
}
