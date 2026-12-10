// Prints "id x y width height" of the first on-screen window whose title contains the argument.
import CoreGraphics
let wanted = CommandLine.arguments[1]
let list = CGWindowListCopyWindowInfo([.optionOnScreenOnly], kCGNullWindowID) as? [[String: Any]] ?? []
for w in list {
    let name = w[kCGWindowName as String] as? String ?? ""
    if name.contains(wanted), let id = w[kCGWindowNumber as String] as? Int, let b = w[kCGWindowBounds as String] as? [String: Any] {
        print(id, b["X"]!, b["Y"]!, b["Width"]!, b["Height"]!)
        break
    }
}
