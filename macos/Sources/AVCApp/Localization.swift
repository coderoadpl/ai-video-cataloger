import AVCCore
import Foundation

struct Localization: Sendable {
    static let languages = ["en", "pl"]
    static let system = Localization(
        language: Bundle.preferredLocalizations(from: languages, forPreferences: Locale.preferredLanguages).first ?? languages[0]
    )

    let locale: Locale
    private let bundle: Bundle

    init(language: String) {
        let current = Locale.current
        locale = current.language.languageCode?.identifier == language ? current : Locale(identifier: language)
        bundle = Bundle.module.path(forResource: language, ofType: "lproj").flatMap(Bundle.init(path:)) ?? .module
    }

    func callAsFunction(_ key: String.LocalizationValue) -> String {
        String(localized: key, bundle: bundle, locale: locale)
    }

    func number(_ value: Int) -> String {
        value.formatted(.number.locale(locale))
    }

    func bytes(_ count: Int) -> String {
        Int64(count).formatted(.byteCount(style: .file).locale(locale))
    }

    func label(for person: some NamedPerson) -> String {
        person.displayName ?? self("Person \(person.fallbackIndex + 1)")
    }

    func label(for variant: MediaVariant) -> String {
        variant.configID == MediaVariant.legacyConfigID ? self("settings partly unknown") : variant.label
    }

    func description(of error: any Error) -> String {
        let text = self
        guard let error = error as? CatalogError else { return error.localizedDescription }
        return switch error {
        case .databaseMissing(let database):
            text("No catalog database (\(database)) exists yet. Analyse a folder in AI Video Cataloger first.")
        case .migrationRequired(let database, let found, let supported):
            text("\(database) uses schema \(found); this reader needs \(supported). Open AI Video Cataloger once so it can migrate the catalog.")
        case .snapshotIncompatible(let database, let found, let supported):
            text("\(database) uses schema \(found), newer than the supported \(supported). Update this app.")
        case .sourceKeepsChanging(let database):
            text("\(database) keeps changing while it is being copied. Try again in a moment.")
        case .snapshotDamaged(let database, let detail):
            text("The copy of \(database) failed its integrity check: \(detail)")
        case .writeRejected:
            text("The native reader refused a statement that could modify the catalog.")
        case .emptySearchQuery:
            text("Enter at least one word to search for.")
        case .relevanceRequiresQuery:
            text("Sorting by best match needs a search.")
        case .unboundParameter, .sqlite:
            text("The catalog could not be read: \(error.localizedDescription)")
        }
    }
}

protocol NamedPerson {
    var displayName: String? { get }
    var fallbackIndex: Int { get }
}

extension PersonSummary: NamedPerson {}
extension FilePerson: NamedPerson {}

extension String {
    var captureDate: String { prefix(16).replacingOccurrences(of: "T", with: " ") }
}
