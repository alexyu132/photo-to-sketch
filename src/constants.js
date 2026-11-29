// Bed and pen-plotter constants shared by the converter and the UI.
// Bed is 118x140mm portrait (shared with the plotter tools).

export const BEDW = 118;
export const BEDH = 140;
export const MARG = 5;
// BIC Cristal datasheet line width: the 1.6 mm figure is the ball diameter,
// the drawn line is 0.42 mm. All spacing below derives from this w.
export const LINE_W = 0.42;
// Input photos are downscaled to at most this width before conversion.
export const MAXW = 680;
// Analysis grid for the ported engines: 262 x 311 cells of 0.45 mm — the
// same grid Photo to Plot uses.
export const PGW = 262;
export const PGH = 311;
export const PCELL = 0.45;
