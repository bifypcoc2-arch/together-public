import AppIntents
import Foundation
import TogetherNative

@available(iOS 16.0, *)
enum TogetherEvent: String, AppEnum {
    case opened = "app_opened"
    case closed = "app_closed"
    case test = "activity_updated"

    static var typeDisplayRepresentation = TypeDisplayRepresentation(name: "Together Event")
    static var caseDisplayRepresentations: [Self: DisplayRepresentation] = [
        .opened: "Opened", .closed: "Closed", .test: "Test"
    ]
}

@available(iOS 16.0, *)
struct ReportTogetherActivity: AppIntent {
    static var title: LocalizedStringResource = "Report Together Activity"
    static var description = IntentDescription("Send an event for an app you selected in a personal automation.")
    static var openAppWhenRun = false

    @Parameter(title: "Event") var event: TogetherEvent
    @Parameter(title: "App Name", default: "Telegram") var app: String

    static var parameterSummary: some ParameterSummary {
        Summary("Report \(\.$event) for \(\.$app)")
    }

    func perform() async throws -> some IntentResult {
        let credentials: TogetherCredentials.Credential
        do {
            credentials = try TogetherCredentials.load()
        } catch {
            throw TogetherIntentError.setup
        }
        let appName = app.trimmingCharacters(in: .whitespacesAndNewlines)
        guard event == .test || (1...80).contains(appName.count) else { throw TogetherIntentError.name }
        let stamp = ISO8601DateFormatter()
        stamp.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
        let payload = Event(event: event.rawValue, app_name: event == .test ? nil : appName,
                            timestamp: stamp.string(from: Date()), test: event == .test)
        var request = URLRequest(url: credentials.url.appendingPathComponent("ingest/activity"))
        request.httpMethod = "POST"
        request.timeoutInterval = 10
        request.setValue("application/json", forHTTPHeaderField: "Content-Type")
        request.setValue(credentials.key, forHTTPHeaderField: "X-Device-Key")
        request.httpBody = try JSONEncoder().encode(payload)
        let configuration = URLSessionConfiguration.ephemeral
        configuration.urlCache = nil
        let session = URLSession(configuration: configuration, delegate: NoRedirect(), delegateQueue: nil)
        defer { session.finishTasksAndInvalidate() }
        let (data, response) = try await session.data(for: request)
        guard let code = (response as? HTTPURLResponse)?.statusCode, code == 200 else {
            throw TogetherIntentError.delivery
        }
        let receipt = try JSONDecoder().decode(Receipt.self, from: data)
        if event == .test && !receipt.accepted { throw TogetherIntentError.delivery }
        return .result()
    }

    private struct Event: Encodable {
        let event: String
        let app_name: String?
        let timestamp: String
        let test: Bool
    }

    private struct Receipt: Decodable { let accepted: Bool }

    private final class NoRedirect: NSObject, URLSessionTaskDelegate {
        func urlSession(_ session: URLSession, task: URLSessionTask,
                        willPerformHTTPRedirection response: HTTPURLResponse, newRequest request: URLRequest,
                        completionHandler: @escaping (URLRequest?) -> Void) {
            completionHandler(nil)
        }
    }
}

@available(iOS 16.0, *)
enum TogetherIntentError: LocalizedError {
    case setup, name, delivery
    var errorDescription: String? {
        switch self {
        case .setup: return String(localized: "Open Together and set up this iPhone first.")
        case .name: return String(localized: "Enter the name of the selected app.")
        case .delivery: return String(localized: "Together could not accept this event. Check sharing and the connection.")
        }
    }
}
