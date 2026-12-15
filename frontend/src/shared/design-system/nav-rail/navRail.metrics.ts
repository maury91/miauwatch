import { controlSize, space } from '../tokens';

/** The compact rail's width: pages put their content, and the app logo, right of it. */
export const navRailWidth = `${parseFloat(controlSize.md.height) + parseFloat(space.xs) * 2}rem`;
