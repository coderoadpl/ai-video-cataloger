// swift-tools-version: 6.2
import PackageDescription

let strict: [SwiftSetting] = [
    .swiftLanguageMode(.v6),
    .treatAllWarnings(as: .error),
]

let package = Package(
    name: "AVCNative",
    defaultLocalization: "en",
    platforms: [.macOS(.v15)],
    products: [
        .library(name: "AVCCore", targets: ["AVCCore"]),
        .executable(name: "AVCApp", targets: ["AVCApp"]),
        .executable(name: "avc-bench", targets: ["avc-bench"]),
    ],
    targets: [
        .target(name: "AVCCore", swiftSettings: strict, linkerSettings: [.linkedLibrary("sqlite3")]),
        .target(
            name: "AVCSynthetic",
            dependencies: ["AVCCore"],
            resources: [.copy("Resources/catalog-schema.sql"), .copy("Resources/photos-schema.sql")],
            swiftSettings: strict
        ),
        .executableTarget(
            name: "AVCApp",
            dependencies: ["AVCCore"],
            resources: [
                .copy("Resources/land-110m.json"),
                .process("Resources/en.lproj"),
                .process("Resources/pl.lproj"),
            ],
            swiftSettings: strict
        ),
        .executableTarget(name: "avc-bench", dependencies: ["AVCCore", "AVCSynthetic"], swiftSettings: strict),
        .testTarget(
            name: "AVCCoreTests",
            dependencies: ["AVCCore", "AVCSynthetic"],
            resources: [.copy("Fixtures")],
            swiftSettings: strict
        ),
        .testTarget(name: "AVCAppTests", dependencies: ["AVCApp", "AVCCore", "AVCSynthetic"], swiftSettings: strict),
    ]
)
