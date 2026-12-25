struct RefreshSchedule {
    static let longestWait = Duration.seconds(10)
    static let firstRetry = Duration.seconds(4)
    static let longestRetry = Duration.seconds(60)

    private var pending: (signature: SourceSignature?, since: ContinuousClock.Instant)?
    private var retry: (after: Duration, at: ContinuousClock.Instant)?

    mutating func isDue(_ signature: SourceSignature?, now: ContinuousClock.Instant) -> Bool {
        if let retry { return now >= retry.at }
        guard let pending else {
            pending = (signature, now)
            return false
        }
        self.pending?.signature = signature
        return pending.signature == signature || pending.since.duration(to: now) >= Self.longestWait
    }

    mutating func succeeded() { self = RefreshSchedule() }

    mutating func failed(now: ContinuousClock.Instant) {
        let delay = retry.map { min($0.after * 2, Self.longestRetry) } ?? Self.firstRetry
        (pending, retry) = (nil, (delay, now + delay))
    }
}
