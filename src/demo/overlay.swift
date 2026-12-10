// Draws on recorded frames (window screenshots at 2x scale).
//   overlay grid <in> <out>
//       labelled 50-point grid, for measuring pointer targets
//   overlay compose <jobs.tsv> <titleBarPoints>
//       one output frame per line: in \t out \t x \t y \t click \t caption
//       x, y: pointer in window points; click: 0..1 progress of a click ripple (-1 = none);
//       caption: keys to show (e.g. "⌘S"), or empty. Output is at 1x, without the title bar.
import AppKit

let scale: CGFloat = 2

func loadImage(_ path: String) -> CGImage? {
    NSImage(contentsOfFile: path)?.cgImage(forProposedRect: nil, context: nil, hints: nil)
}

func makeContext(_ w: Int, _ h: Int) -> CGContext {
    CGContext(data: nil, width: w, height: h, bitsPerComponent: 8, bytesPerRow: 0,
              space: CGColorSpace(name: CGColorSpace.sRGB)!, bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue)!
}

func save(_ ctx: CGContext, _ path: String) {
    guard let cg = ctx.makeImage() else { return }
    let rep = NSBitmapImageRep(cgImage: cg)
    try? rep.representation(using: .png, properties: [:])?.write(to: URL(fileURLWithPath: path))
}

func withAppKit(_ ctx: CGContext, _ body: () -> Void) {
    NSGraphicsContext.saveGraphicsState()
    NSGraphicsContext.current = NSGraphicsContext(cgContext: ctx, flipped: true)
    body()
    NSGraphicsContext.restoreGraphicsState()
}

let args = CommandLine.arguments
if args[1] == "grid", let cg = loadImage(args[2]) {
    let ctx = makeContext(cg.width, cg.height)
    ctx.draw(cg, in: CGRect(x: 0, y: 0, width: cg.width, height: cg.height))
    ctx.translateBy(x: 0, y: CGFloat(cg.height)); ctx.scaleBy(x: scale, y: -scale)
    let wp = CGFloat(cg.width) / scale, hp = CGFloat(cg.height) / scale
    withAppKit(ctx) {
        for v in stride(from: CGFloat(0), to: max(wp, hp), by: 50) {
            let major = v.truncatingRemainder(dividingBy: 100) == 0
            (major ? NSColor.yellow.withAlphaComponent(0.55) : NSColor.cyan.withAlphaComponent(0.3)).setStroke()
            let p = NSBezierPath(); p.lineWidth = 0.5
            p.move(to: NSPoint(x: v, y: 0)); p.line(to: NSPoint(x: v, y: hp))
            p.move(to: NSPoint(x: 0, y: v)); p.line(to: NSPoint(x: wp, y: v)); p.stroke()
            if major {
                let a: [NSAttributedString.Key: Any] = [.font: NSFont.boldSystemFont(ofSize: 9), .foregroundColor: NSColor.yellow, .backgroundColor: NSColor.black.withAlphaComponent(0.7)]
                ("\(Int(v))" as NSString).draw(at: NSPoint(x: v + 1, y: 1), withAttributes: a)
                ("\(Int(v))" as NSString).draw(at: NSPoint(x: 1, y: v + 1), withAttributes: a)
            }
        }
    }
    save(ctx, args[3])
} else if args[1] == "compose" {
    let titleBar = CGFloat(Double(args[3]) ?? 28)
    // The classic macOS arrow, tip at (0, 0); drawn here because NSCursor's
    // image isn't available to a command-line tool
    func arrow(at x: CGFloat, _ y: CGFloat) -> NSBezierPath {
        // 1.6x the real size, so it stays visible when the GIF is shown smaller
        let k: CGFloat = 1.6
        let pts: [(CGFloat, CGFloat)] = [(0, 0), (0, 17), (4.2, 13.2), (7, 19.6), (9.8, 18.4), (7.1, 12.1), (12.4, 12.1)]
        let p = NSBezierPath()
        p.move(to: NSPoint(x: x + pts[0].0 * k, y: y + pts[0].1 * k))
        for q in pts.dropFirst() { p.line(to: NSPoint(x: x + q.0 * k, y: y + q.1 * k)) }
        p.close()
        p.lineJoinStyle = .round
        return p
    }
    var cache: (String, CGImage)?
    let text = (try? String(contentsOfFile: args[2], encoding: .utf8)) ?? ""
    for line in text.split(separator: "\n", omittingEmptySubsequences: true) {
        let f = line.split(separator: "\t", omittingEmptySubsequences: false).map(String.init)
        guard f.count >= 5, let x = Double(f[2]), let y = Double(f[3]), let click = Double(f[4]) else { continue }
        let caption = f.count > 5 ? f[5] : ""
        let src: CGImage
        if let c = cache, c.0 == f[0] { src = c.1 } else if let img = loadImage(f[0]) { src = img; cache = (f[0], img) } else { continue }
        let wp = CGFloat(src.width) / scale, hp = CGFloat(src.height) / scale - titleBar
        let ctx = makeContext(Int(wp), Int(hp))
        ctx.interpolationQuality = .high
        // Draw the window at 1x, shifted up by the title bar; then work in flipped point coordinates
        ctx.draw(src, in: CGRect(x: 0, y: 0, width: wp, height: hp + titleBar))
        ctx.translateBy(x: 0, y: hp); ctx.scaleBy(x: 1, y: -1)
        let py = CGFloat(y) - titleBar
        withAppKit(ctx) {
            if !caption.isEmpty {
                let a: [NSAttributedString.Key: Any] = [.font: NSFont.systemFont(ofSize: 22, weight: .semibold), .foregroundColor: NSColor.white]
                let s = (caption as NSString).size(withAttributes: a)
                let box = NSRect(x: (wp - s.width) / 2 - 18, y: hp - 110, width: s.width + 36, height: s.height + 16)
                NSColor.black.withAlphaComponent(0.72).setFill()
                NSBezierPath(roundedRect: box, xRadius: 10, yRadius: 10).fill()
                (caption as NSString).draw(at: NSPoint(x: box.minX + 18, y: box.minY + 8), withAttributes: a)
            }
            if click >= 0 {
                let r = CGFloat(5 + 18 * click)
                NSColor(calibratedRed: 0.3, green: 0.62, blue: 1, alpha: CGFloat(0.6 * (1 - click))).setFill()
                NSBezierPath(ovalIn: NSRect(x: CGFloat(x) - r, y: py - r, width: r * 2, height: r * 2)).fill()
            }
            let shape = arrow(at: CGFloat(x), py)
            NSGraphicsContext.saveGraphicsState()
            let shadow = NSShadow()
            shadow.shadowBlurRadius = 3; shadow.shadowOffset = NSSize(width: 0.5, height: -1.5)
            shadow.shadowColor = NSColor.black.withAlphaComponent(0.5); shadow.set()
            NSColor.black.setFill(); shape.fill()
            NSGraphicsContext.restoreGraphicsState()
            NSColor.white.setFill(); shape.fill()
            NSColor.black.setStroke(); shape.lineWidth = 1.6; shape.stroke()
        }
        save(ctx, f[1])
    }
}
