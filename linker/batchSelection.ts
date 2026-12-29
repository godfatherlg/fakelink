/**
 * Markdown note paths inside a folder (recursive). An empty folder path means
 * the whole vault. Shared by the folder-scoped batch conversion command and
 * covered by tests.
 */
export function pathsInFolder(paths: string[], folderPath: string): string[] {
    const prefix = folderPath.replace(/\\/g, '/').replace(/^\/+|\/+$/g, '');
    if (!prefix) return [...paths];
    return paths.filter((p) => p.replace(/\\/g, '/').startsWith(prefix + '/'));
}
