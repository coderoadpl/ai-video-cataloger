import Foundation

package func runHdiutil(_ arguments: [String]) throws {
    let process = Process()
    process.executableURL = URL(fileURLWithPath: "/usr/bin/hdiutil")
    process.arguments = arguments
    process.standardInput = FileHandle.nullDevice
    let exited = DispatchSemaphore(value: 0)
    process.terminationHandler = { _ in exited.signal() }
    try process.run()
    guard exited.wait(timeout: .now() + .seconds(90)) == .success else {
        if process.isRunning { process.terminate() }
        if exited.wait(timeout: .now() + .seconds(5)) == .timedOut, process.isRunning {
            kill(process.processIdentifier, SIGKILL)
        }
        throw SyntheticCatalogError(description: "hdiutil timed out: \(arguments.joined(separator: " "))")
    }
    guard process.terminationStatus == 0 else {
        throw SyntheticCatalogError(description: "hdiutil exited \(process.terminationStatus): \(arguments.joined(separator: " "))")
    }
}
