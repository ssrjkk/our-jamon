import AppKit
import Vision
let url = URL(fileURLWithPath: CommandLine.arguments[1])
let request = VNRecognizeTextRequest()
request.recognitionLevel = .accurate
request.recognitionLanguages = ["ru-RU", "en-US"]
try VNImageRequestHandler(url: url).perform([request])
for item in request.results ?? [] {
    print(item.topCandidates(1).first?.string ?? "")
}
