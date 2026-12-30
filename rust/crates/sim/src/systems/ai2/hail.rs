//! reputation/hail.ts `assistWillingness`: whether a hailed ship helps a
//! disabled or dry pilot, and on what terms.
//!
//! **#478: KNOWN WRONG, WILL CHANGE.** The rule is ported exactly as the
//! oracle has it (main 743cb475) and is due to be corrected on main; it is
//! alone in this file so that only this file changes with it. Its one
//! caller in the TS simulation is a pilot's hail action (the `applyHail`
//! path of encounters/hail_plugin.ts, wave 4), so no system calls it yet.

/// The hailed ship's stance toward the pilot (`Disposition` of hail.ts).
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum HailStance { Hostile, NotHostile }

/// TS `AssistWillingness`.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum AssistWillingness { Willing, ForPay, Unwilling, Refuse, SellFuel }

/// TS `AssistNeed`.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum AssistNeed { Disabled, Fuel }

/// `assistWillingness`. `takes_bribes`: shipTakesBribes(govt, aiType).
pub fn assist_willingness(stance: HailStance, takes_bribes: bool, ai_type: Option<i16>, rank_always_assists: bool,
    free: bool, need: Option<AssistNeed>) -> AssistWillingness {
    // rankBattleAssistance: not from a trader (isTraderAiType).
    if free || (rank_always_assists && !matches!(ai_type, Some(1 | 2))) {
        return AssistWillingness::Willing;
    }
    if stance == HailStance::Hostile {
        return if takes_bribes { AssistWillingness::ForPay } else { AssistWillingness::Unwilling };
    }
    if need == Some(AssistNeed::Fuel) { AssistWillingness::SellFuel } else { AssistWillingness::Refuse }
}

#[cfg(test)]
mod tests {
    use super::*;
    use AssistWillingness::*;

    /// The cases of reputation/hail_test.ts "assistWillingness".
    #[test]
    fn as_the_oracle() {
        let f = assist_willingness;
        let (h, n) = (HailStance::Hostile, HailStance::NotHostile);
        for ai in [Some(1), Some(2), Some(3), Some(4), None] {
            assert_eq!(f(h, true, ai, false, false, Some(AssistNeed::Disabled)), ForPay);
            assert_eq!(f(h, false, ai, false, false, Some(AssistNeed::Fuel)), Unwilling);
            assert_eq!(f(n, true, ai, false, false, Some(AssistNeed::Disabled)), Refuse);
            assert_eq!(f(n, false, ai, false, false, Some(AssistNeed::Fuel)), SellFuel);
            assert_eq!(f(h, false, ai, false, true, None), Willing);
        }
        assert_eq!(f(n, false, Some(3), true, false, None), Willing);
        assert_eq!(f(n, false, Some(1), true, false, None), Refuse);
    }
}
