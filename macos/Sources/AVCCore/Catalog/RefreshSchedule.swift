struct RefreshSchedule {
    static let longestWait = Duration.seconds(10)
    static let firstRetry = Duration.seconds(4)
    static let longestRetry = Duration.seconds(60)

    private var pending: (signature: SourceSignature?, since: ContinuousClock.Instant)?
    private var retry: (after: Duration, at: ContinuousClock.Instant)?
    private var refusedSignature: SourceSignature?
    private var damagedSignature: SourceSignature?

    mutating func isDue(_ signature: SourceSignature?, now: ContinuousClock.Instant, bypassDebounce: Bool = false) -> Bool {
        if let refusedSignature, refusedSignature == signature { return false }
        if let retry { return now >= retry.at }
        if bypassDebounce { pending = nil; return true }
        guard let pending else {
            pending = (signature, now)
            return false
        }
        self.pending?.signature = signature
        return pending.signature == signature || pending.since.duration(to: now) >= Self.longestWait
    }

    mutating func succeeded() { self = RefreshSchedule() }

    mutating func refused(_ signature: SourceSignature) {
        self = RefreshSchedule()
        refusedSignature = signature
    }

    mutating func damaged(_ signature: SourceSignature, now: ContinuousClock.Instant) {
        if damagedSignature == signature { refused(signature) } else { failed(now: now) }
        damagedSignature = signature
    }

    mutating func failed(now: ContinuousClock.Instant) {
        let delay = retry.map { min($0.after * 2, Self.longestRetry) } ?? Self.firstRetry
        (pending, retry, refusedSignature) = (nil, (delay, now + delay), nil)
    }
}
