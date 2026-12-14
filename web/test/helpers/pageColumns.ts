import { screen } from '@testing-library/preact';

export interface PageColumnsElements {
  grid: HTMLElement;
  primary: HTMLElement;
  secondary: HTMLElement;
}

function describeElement(element: Element): string {
  return `<${element.tagName.toLowerCase()}> "${element.textContent.replace(/\s+/g, ' ').trim().slice(0, 40)}"`;
}

// The PageColumns template around two sections (GH-56 UI draft §3.2): the
// nearest element holding both holds exactly two columns, the primary first
// with `inPrimary`, the secondary second with `inSecondary`.
export function pageColumns(
  inPrimary: Element,
  inSecondary: Element,
): PageColumnsElements {
  let grid = inPrimary.parentElement;
  while (grid && !grid.contains(inSecondary)) grid = grid.parentElement;
  if (!grid) {
    throw new Error(
      `${describeElement(inPrimary)} and ${describeElement(inSecondary)} share no element`,
    );
  }
  const columns = Array.from(grid.children);
  const [primary, secondary] = columns;
  if (
    columns.length !== 2 ||
    !(primary instanceof HTMLElement) ||
    !(secondary instanceof HTMLElement)
  ) {
    throw new Error(
      `expected two columns in ${describeElement(grid)}, found ${String(columns.length)} children`,
    );
  }
  if (!primary.contains(inPrimary) || !secondary.contains(inSecondary)) {
    throw new Error(
      `expected ${describeElement(inPrimary)} in the first column and ${describeElement(inSecondary)} in the second`,
    );
  }
  return { grid, primary, secondary };
}

// True when `element` sits before `other` in the DOM, outside it.
export function isBefore(element: Element, other: Element): boolean {
  return (
    !other.contains(element) &&
    (element.compareDocumentPosition(other) &
      Node.DOCUMENT_POSITION_FOLLOWING) !==
      0
  );
}

// The elements in DOM order, each one before the next.
export function inDomOrder(elements: Element[]): boolean {
  return elements.every((element, index) => {
    const previous = elements[index - 1];
    return previous === undefined || isBefore(previous, element);
  });
}

export function mainLandmark(): HTMLElement {
  return screen.getByRole('main');
}
