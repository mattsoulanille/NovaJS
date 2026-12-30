//! One module per TS plugin area. Each `pub fn` is one TS system, named in its
//! doc comment, ported line by line from the TS source it cites.
pub mod combat;
pub mod derive;
pub(crate) mod hulls;
pub mod movement;
pub mod npc;
pub mod projectiles;
pub mod providers;
pub mod ship;
pub mod spawn;
pub mod time;
pub mod travel;
pub mod weapons;
// combat remainder (combat2 stage)
pub mod cloak;
pub mod combat2;
pub mod ionization;
pub mod point_defense;
pub mod beams;
pub(crate) mod in_flight;
// escorts track (escorts stage)
pub mod bays;
pub mod escorts;
pub mod formation;
pub mod lost_leader;
pub mod hostility;
// full NPC AI (ai2 stage)
pub mod ai2;
// encounters and world objects (encounters stage)
pub mod asteroids;
pub mod encounters;
// ships flown by players (player stage)
pub mod player;
// missions, reputation, NCB, economy (missions stage)
pub mod missions;
pub mod contraband;
pub mod reputation; // missions track
// the escorts of players (player_escorts stage)
pub mod player_escorts;
