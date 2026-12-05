# VoxelHelm — Desktop design system (baseline notes)

> Superseded and expanded in [UI_DESIGN_SYSTEM.md](UI_DESIGN_SYSTEM.md).

Purpose: a dense server-management workspace, with operational status and controls always easy to find.

- Surfaces: charcoal #161a19, raised #1c2220, separators #303a35. Emerald #55c68a indicates an action or active state. Light theme remains available.
- Typography: Segoe UI, 13px controls, 12px supporting labels, 21px page titles. Monospace is reserved for console output and paths.
- Layout: collapsible 216px left navigation, compact server selector, single scrollable workspace, 28px status bar. At 800px the navigation can collapse to 56px.
- Components: 5px corners, one-pixel borders, distinct primary action, visible keyboard focus, descriptive empty states, no decorative dashboard numbers.
- Interaction: pages preserve current server and data. Navigation does not initiate commands. All destructive or external operations retain existing confirmation and security behavior. Values unavailable from a source appear as a dash.
- Localization: Turkish, English, Russian labels and navigation. Technical backend messages may remain English and must not be disguised as translated diagnoses.
- Accessibility: native buttons, labels, semantic sections, focus outline, scrolling at zoom. No persistent animation.
