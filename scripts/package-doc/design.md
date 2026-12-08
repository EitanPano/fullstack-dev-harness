# Design

<!-- form: design/1 -->

The rules of this frontend's look. The brand every frontend shares is the root
`.doc/product-definition.md › Design`; a value stated here wins for this frontend. Fill every
`<!-- FILL: … -->` marker before the first plan that touches this frontend.

A decision is one table row of at most 30 words a cell; its reasons, mockups and history stay in
the plan the row cites (`Source`: `plan NNN` or `owner, YYYY-MM-DD`). Never a page inventory: a
page gets a row only where it departs from a pattern.

## Reference apps

<!-- FILL: one to three products whose layout and look are the target (the shell follows them), or "none" -->

## Primary viewport

<!-- FILL: phone first | desktop first; the breakpoints that matter -->

## Tokens

The defaults are generated: this package's `AGENTS.md › Styling` names the files. `default` keeps
one; an override names the token, its value and the plan that changed the token file.

| Group     | Decides                                    | This frontend | Source    |
| --------- | ------------------------------------------ | ------------- | --------- |
| Colour    | brand, surfaces, status colours            | default       | bootstrap |
| Type      | family, sizes, line heights, reading width | default       | bootstrap |
| Spacing   | the scale, section gaps, page gutters      | default       | bootstrap |
| Radius    | the scale from the brand radius            | default       | bootstrap |
| Elevation | borders and the three shadows              | default       | bootstrap |
| Motion    | durations, easing, reduced motion          | default       | bootstrap |
| Layout    | breakpoints, container width               | default       | bootstrap |

## Shell

None yet: the first plan that adds a page decides how the frame every page shares changes
(navigation, header, brand), as its `shell` line. The frontend agent keeps this section equal to the latest
plan's `shell` line.

## Page patterns

A pattern a page follows (list, detail, form, dashboard).

| Pattern | Layout | States: loading, empty, error | Source |
| ------- | ------ | ----------------------------- | ------ |

## Components

A shared component the product added.

| Component | Use it when | Source |
| --------- | ----------- | ------ |

## Rules

A rule of the look a plan decided (spacing, motion, imagery, copy).

| Rule | Source |
| ---- | ------ |
