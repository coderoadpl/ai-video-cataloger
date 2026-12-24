import AVCCore
import Foundation
import Testing
@testable import AVCApp

@Suite("English and Polish texts")
struct LocalizationTests {
    private typealias Texts = [String: [String]]

    private static let sources = URL(fileURLWithPath: #filePath).deletingLastPathComponent().appendingPathComponent("../../Sources/AVCApp")
    private static let pluralForms = ["en": Set(["one", "other"]), "pl": Set(["one", "few", "many", "other"])]

    private static func property(_ language: String, _ file: String) throws -> [String: Any] {
        let url = sources.appendingPathComponent("Resources/\(language).lproj/Localizable.\(file)")
        return try #require(try PropertyListSerialization.propertyList(from: Data(contentsOf: url), format: nil) as? [String: Any])
    }

    private static func plurals(_ language: String) throws -> [String: [String: String]] {
        try property(language, "stringsdict").mapValues { entry in
            let count = try #require((entry as? [String: Any])?["count"] as? [String: String])
            return count.filter { !$0.key.hasPrefix("NSString") }
        }
    }

    private static func texts(_ language: String) throws -> Texts {
        let plain = try #require(try property(language, "strings") as? [String: String]).mapValues { [$0] }
        return plain.merging(try plurals(language).mapValues { Array($0.values) }) { $0 + $1 }
    }

    private static func placeholders(_ text: String) -> [String] {
        text.matches(of: /%(?:\d+\$)?(@|lld)/).map { String($0.output.1) }.sorted()
    }

    @Test func bothLanguagesHaveTheSameKeysAndNoEmptyTexts() throws {
        let (english, polish) = (try Self.texts("en"), try Self.texts("pl"))
        #expect(english.count > 80)
        #expect(Set(english.keys).symmetricDifference(polish.keys) == [])
        for texts in [english, polish] {
            #expect(texts.filter { $0.value.contains { $0.trimmingCharacters(in: .whitespaces).isEmpty } }.isEmpty)
            #expect(texts.filter { $0.value.count > 4 }.isEmpty)
        }
    }

    @Test(arguments: Localization.languages)
    func translationsKeepEveryPlaceholder(_ language: String) throws {
        for (key, texts) in try Self.texts(language) {
            for text in texts { #expect(Self.placeholders(text) == Self.placeholders(key), "\(key) → \(text)") }
        }
    }

    @Test(arguments: Localization.languages)
    func pluralsCoverEveryFormOfTheLanguage(_ language: String) throws {
        for (key, forms) in try Self.plurals(language) { #expect(Set(forms.keys) == Self.pluralForms[language], "\(key)") }
    }

    @Test func everyTextInTheSourcesIsTranslatedAndNoneIsUnused() throws {
        var used: Set<String> = []
        for (_, source) in try Self.sourceFiles() {
            for match in source.matches(of: /(?:text|self)\("((?:\\\((?:[^()]|\([^()]*\))*\)|[^"\\])*)"\)/) {
                used.insert(Self.normalized(String(match.output.1)))
            }
        }
        let known = Set(try Self.texts("en").keys.map { $0.replacing(/%(@|lld)/, with: "%") })
        #expect(known.symmetricDifference(used) == [])
    }

    private static func sourceFiles() throws -> [(name: String, source: String)] {
        try FileManager.default.contentsOfDirectory(at: sources, includingPropertiesForKeys: nil)
            .filter { $0.pathExtension == "swift" }
            .map { ($0.lastPathComponent, try String(contentsOf: $0, encoding: .utf8)) }
    }

    private static func normalized(_ literal: String) -> String {
        literal.replacing(/\\\((?:[^()]|\([^()]*\))*\)/, with: "%")
    }

    @Test func noViewShowsAFixedText() throws {
        let controls = /(?:Text|Button|Label|Toggle|Picker|Menu|Section|LabeledSection|DisclosureGroup|ProgressView|ContentUnavailableView|help|accessibilityLabel)\("/
        for (name, source) in try Self.sourceFiles() { #expect(source.matches(of: controls).isEmpty, "\(name)") }
    }

    @Test(arguments: [(1, "1 plik"), (2, "2 pliki"), (5, "5 plików"), (12, "12 plików"), (22, "22 pliki"), (25, "25 plików")])
    func polishCountsUseTheRightForm(count: Int, expected: String) {
        #expect(Localization(language: "pl")("\(count) files") == expected)
    }

    @Test func numbersAndErrorsFollowTheLanguage() {
        let (english, polish) = (Localization(language: "en"), Localization(language: "pl"))
        #expect(english("\(1) files") == "1 file" && english("\(2) files") == "2 files")
        #expect(polish("\(12345) files") == "\(polish.number(12345)) plików")
        #expect(polish("\("0:10") (\(3) of \(4) videos)") == "0:10 (z 3 na 4 filmów)")
        #expect(polish.description(of: CatalogError.emptySearchQuery) == "Wpisz co najmniej jedno słowo do wyszukania.")
        #expect(polish.description(of: CatalogError.migrationRequired(database: "catalog.db", found: 3, supported: 9))
            == "Baza catalog.db ma schemat 3, a ta aplikacja wymaga schematu 9. Otwórz raz AI Video Cataloger, aby zaktualizować katalog.")
    }
}
