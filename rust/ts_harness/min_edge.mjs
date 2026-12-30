/** The shortest distance of two unequal points of a polygon that the shape tests draw, in px (collision_diff.mjs, and short_edge.mjs, which measures why): a thousandth of the shortest edge
 * that data can bring (1 px, NO_PANIC.md "An edge too short to have a side"), and over a hundred times the longest for which Rust's fast test differs in a hull of up to 2048 px. */
export const MIN_EDGE = 1e-3;
