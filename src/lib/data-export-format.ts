/**
 * Marks a `GET /api/data/export` file. `POST /api/data/import` and the Datos
 * page use it to tell a backup apart from any other JSON, which has a
 * different shape and cannot be restored.
 */
export const DATA_EXPORT_FORMAT = 'finance-tracker/export'
