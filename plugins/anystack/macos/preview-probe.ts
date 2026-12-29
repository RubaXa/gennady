// @file: Native, out-of-process macOS check of a visible control and one resulting state.
// @spec: CLI-SDD-STATE
// @consumers: preview/diagnostics

/** @purpose Keep the native observer inside the macOS preview adapter, outside app builds. */
export const swiftPreviewProbe = String.raw`
import AppKit
import ScreenCaptureKit
import CoreMedia

func finish(_ result: [String: Any]) -> Never {
    guard let data = try? JSONSerialization.data(withJSONObject: result) else { exit(2) }
    print(String(decoding: data, as: UTF8.self))
    exit(0)
}
func unavailable(_ reason: String) -> Never {
    finish(["status": "UNCONFIRMED", "reason": reason])
}
func attribute(_ element: AXUIElement, _ key: String) -> CFTypeRef? {
    var value: CFTypeRef?
    return AXUIElementCopyAttributeValue(element, key as CFString, &value) == .success ? value : nil
}
func bounds(_ element: AXUIElement) -> CGRect? {
    guard let origin = attribute(element, kAXPositionAttribute), let size = attribute(element, kAXSizeAttribute),
          CFGetTypeID(origin) == AXValueGetTypeID(), CFGetTypeID(size) == AXValueGetTypeID() else { return nil }
    var point = CGPoint.zero
    var extent = CGSize.zero
    guard AXValueGetValue(origin as! AXValue, .cgPoint, &point),
          AXValueGetValue(size as! AXValue, .cgSize, &extent) else { return nil }
    return CGRect(origin: point, size: extent)
}
struct Item {
    let element: AXUIElement
    let rect: CGRect
    let names: [String]
    let role: String
}
func items(_ app: AXUIElement) -> [Item] {
    let windows = attribute(app, kAXWindowsAttribute) as? [AXUIElement] ?? []
    var result: [Item] = []
    var limit = 2000
    func visit(_ el: AXUIElement, _ clip: CGRect, _ depth: Int) {
        guard depth < 42, limit > 0 else { return }
        limit -= 1
        let role = attribute(el,kAXRoleAttribute) as? String ?? ""
        guard role != "AXSecureTextField", role != "AXTextField", role != "AXTextArea" else { return }
        let frame = bounds(el)
        let area = frame.map { clip.intersection($0) } ?? clip
        if frame != nil && !area.isEmpty {
            let keys = [kAXTitleAttribute,kAXDescriptionAttribute,kAXIdentifierAttribute] + (role == "AXStaticText" ? [kAXValueAttribute] : [])
            let names = keys.compactMap { attribute(el,$0) as? String }.filter { !$0.isEmpty && $0.count <= 160 }
            if !names.isEmpty { result.append(Item(element: el, rect: area, names: names,role:role)) }
        }
        let next = role == "AXScrollArea" ? area : clip
        if next.isEmpty { return }
        for child in attribute(el,kAXChildrenAttribute) as? [AXUIElement] ?? [] {
            visit(child, next, depth+1)
        }
    }
    for w in windows where attribute(w,kAXMinimizedAttribute) as? Bool != true {
        if let rect = bounds(w) { visit(w,rect,0) }
    }
    return result
}
func visible(_ item: Item, _ pid: pid_t) -> Bool {
    let point = CGPoint(x:item.rect.midX,y:item.rect.midY)
    var hit: AXUIElement?
    guard AXUIElementCopyElementAtPosition(AXUIElementCreateSystemWide(),Float(point.x),Float(point.y),&hit) == .success,
          var element = hit else { return false }
    var owner: pid_t = 0
    guard AXUIElementGetPid(element,&owner) == .success, owner == pid else { return false }
    for _ in 0..<42 {
        if CFEqual(element,item.element) { return true }
        guard let parent = attribute(element,kAXParentAttribute),CFGetTypeID(parent) == AXUIElementGetTypeID() else { break }
        element = parent as! AXUIElement
    }
    return false
}
final class Frames: NSObject, SCStreamOutput {
    var times: [Double] = []
    func stream(_ stream: SCStream, didOutputSampleBuffer sampleBuffer: CMSampleBuffer, of type: SCStreamOutputType) {
        guard let metadata = CMSampleBufferGetSampleAttachmentsArray(sampleBuffer,createIfNecessary:false) as? [[SCStreamFrameInfo:Any]],
              let first = metadata.first, first[.status] as? Int == SCFrameStatus.complete.rawValue,
              let ticks = first[.displayTime] as? UInt64 else { return }
        times.append(CMTimeGetSeconds(CMClockMakeHostTimeFromSystemUnits(ticks))*1000)
    }
}
func waitFor(_ seconds: Double, until done: () -> Bool) {
    let deadline = Date().addingTimeInterval(seconds)
    while !done() && Date() < deadline {
        RunLoop.current.run(until: Date().addingTimeInterval(0.01))
    }
}
let args = CommandLine.arguments
guard args.count == 7, let pid = Int32(args[1]), let running = NSRunningApplication(processIdentifier:pid),
      running.bundleIdentifier == args[2],
      running.bundleURL?.resolvingSymlinksInPath().path == URL(fileURLWithPath:args[3]).resolvingSymlinksInPath().path else {
    unavailable("Preview process changed. Check --status.")
}
guard AXIsProcessTrusted() else { unavailable("Accessibility permission required for this terminal. No input sent.") }
let app = AXUIElementCreateApplication(pid)
AXUIElementSetMessagingTimeout(app, 0.5)
let action=args[4], expected=args[5]
var before:[Item] = []
waitFor(1) {
    before = items(app)
    return before.contains { (action.isEmpty || $0.names.contains(action)) && visible($0,pid) }
}
guard before.contains(where: { visible($0,pid) }) else { unavailable("Keep the preview visible and unobscured. No input sent.") }
if action.isEmpty {
    finish(["status":"INSPECTED","items":before.filter { visible($0,pid) }.prefix(80).map { ["role":$0.role,"names":$0.names] }])
}
func matches(_ text:String,_ all:[Item])->[Item] { all.filter { $0.names.contains(text) && visible($0,pid) } }
let targets=matches(action,before)
guard targets.count==1, let item=targets.first, attribute(item.element,kAXEnabledAttribute) as? Bool != false else {
    unavailable("Expected one visible enabled target. Check --inspect. No input sent.")
}
guard matches(expected,before).isEmpty else { unavailable("Expected result is already visible. Choose a distinct outcome.") }
guard CGPreflightPostEventAccess() else { unavailable("Input permission missing. No input sent.") }
let point=CGPoint(x:item.rect.midX,y:item.rect.midY)
// postToPid targets an AppKit window. Its mouse location must be relative to that
// window's top left, whereas Accessibility reports coordinates on the entire desktop.
func targetWindow() -> (Int64, CGRect)? {
    guard let windows = CGWindowListCopyWindowInfo([.optionOnScreenOnly, .excludeDesktopElements], kCGNullWindowID) as? [[String:Any]] else { return nil }
    for info in windows {
        guard info[kCGWindowOwnerPID as String] as? pid_t == pid,
              let rect = info[kCGWindowBounds as String] as? [String:Any],
              let frame = CGRect(dictionaryRepresentation:rect as CFDictionary), frame.contains(point),
              let number = info[kCGWindowNumber as String] as? Int64 else { continue }
        return (number,frame)
    }
    return nil
}
guard let (number,frame)=targetWindow(), let screen=NSScreen.screens.first else {
    unavailable("No visible target window. No input sent.")
}
let frames = Frames()
var capture: SCStream?
if args[6]=="measure" {
    guard CGPreflightScreenCaptureAccess() else { unavailable("Screen recording permission required for --measure. No input sent.") }
    var window: SCWindow?
    SCShareableContent.getExcludingDesktopWindows(true,onScreenWindowsOnly:true) { content,_ in
        let found = content?.windows.first { $0.owningApplication?.processID == pid && Int64($0.windowID) == number }
        DispatchQueue.main.async { window=found }
    }
    waitFor(3){window != nil}
    guard let selected=window else { unavailable("No visible preview window. No input sent.") }
    let config=SCStreamConfiguration()
    config.showsCursor=false
    config.width=160
    config.height=256
    config.minimumFrameInterval=CMTime(value:1,timescale:120)
    let stream=SCStream(filter:SCContentFilter(desktopIndependentWindow:selected),configuration:config,delegate:nil)
    capture=stream
    do { try stream.addStreamOutput(frames,type:.screen,sampleHandlerQueue:.main) }
    catch { unavailable("Cannot attach frame observer. No input sent.") }
    stream.startCapture(completionHandler:nil)
    waitFor(3){!frames.times.isEmpty}
    guard !frames.times.isEmpty else { unavailable("No initial window frame. No input sent.") }
}
func click(_ kind:NSEvent.EventType) -> CGEvent? {
    let p=NSPoint(x:point.x-frame.minX,y:screen.frame.height - (point.y-frame.minY))
    let event=NSEvent.mouseEvent(with:kind,location:p,modifierFlags:[],timestamp:ProcessInfo.processInfo.systemUptime,
        windowNumber:Int(number),context:nil,eventNumber:1,clickCount:1,pressure:kind == .leftMouseDown ? 1 : 0)?.cgEvent
    event?.setIntegerValueField(.mouseEventClickState,value:1)
    event?.setIntegerValueField(.mouseEventWindowUnderMousePointer,value:number)
    event?.setIntegerValueField(.mouseEventWindowUnderMousePointerThatCanHandleThisEvent,value:number)
    return event
}
guard !running.isTerminated, let current=targetWindow(), current.0 == number, current.1 == frame,
      visible(item,pid), bounds(item.element)?.contains(point) == true,
      let down=click(.leftMouseDown),let up=click(.leftMouseUp) else {
    unavailable("Target changed. No input sent.")
}
let start = CMTimeGetSeconds(CMClockGetTime(CMClockGetHostTimeClock()))*1000
down.postToPid(pid)
up.postToPid(pid)
if let stream=capture {
    waitFor(0.8){false}
    stream.stopCapture(completionHandler:nil)
}
var observed=false
waitFor(3){
    observed = !running.isTerminated && matches(expected,items(app)).count == 1
    return observed || running.isTerminated
}
finish(["status": observed ? "OBSERVED":"UNCONFIRMED","reason":observed ? "A new visible target was observed":"Expected target not confirmed after one click. Inspect before any further action.","frames":frames.times.filter{$0>=start}.map{$0-start}])
`;
