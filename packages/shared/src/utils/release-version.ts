// Product releases use the numeric part of the vX.Y.Z tag. Never reflect free-form
// build metadata, package versions or the plugin compatibility default in Account.
export const RELEASE_VERSION_PATTERN = /^(?:0|[1-9]\d{0,8})\.(?:0|[1-9]\d{0,8})\.(?:0|[1-9]\d{0,8})$/;

export function isReleaseVersion(value: unknown): value is string {
  return typeof value === 'string' && RELEASE_VERSION_PATTERN.test(value);
}

export function productVersion(value: unknown, development: boolean): string | null {
  if (isReleaseVersion(value)) return value;
  return development && !value ? 'development' : null;
}
