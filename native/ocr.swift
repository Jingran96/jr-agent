// macOS Vision OCR：中文截图识别明显好于 tesseract，且不花模型额度。
import AppKit
import Foundation
import Vision

guard CommandLine.arguments.count > 1,
  let img = NSImage(contentsOfFile: CommandLine.arguments[1]),
  let cg = img.cgImage(forProposedRect: nil, context: nil, hints: nil)
else { exit(2) }

let req = VNRecognizeTextRequest()
req.recognitionLevel = .accurate
req.recognitionLanguages = ["zh-Hans", "en-US"]
req.usesLanguageCorrection = true
try VNImageRequestHandler(cgImage: cg, options: [:]).perform([req])
for o in req.results ?? [] {
  if let t = o.topCandidates(1).first { print(t.string) }
}
