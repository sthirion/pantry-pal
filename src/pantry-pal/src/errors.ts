import { HTTPException } from 'hono/http-exception';
import type { Context } from 'hono';
import type { ContentfulStatusCode } from 'hono/utils/http-status';
import type {
  ApiError,
  ApiErrorCode,
  ApiErrorDetail,
  ItemMutationRejection,
  ListItem,
  ListMutationRejection,
  MoveRejectionCode,
  NameInUseError,
  NameInUseList,
  NameOnListError,
  ShoppingList,
} from '@pantry-pal/shared';

/** Thrown by the validation helpers; mapped to `400 validation_failed`. */
export class ValidationError extends Error {
  constructor(public readonly details: ApiErrorDetail[]) {
    super('Request is invalid.');
    this.name = 'ValidationError';
  }
}

interface ErrorRow {
  status: ContentfulStatusCode;
  code: ApiErrorCode;
  message: string;
}

const INTERNAL: ErrorRow = {
  status: 500,
  code: 'internal_error',
  message: 'An unexpected error occurred.',
};

const ITEM_ON_OTHER_LIST: ErrorRow = {
  status: 409,
  code: 'item_on_other_list',
  message: 'Item is on another list.',
};

/** Rows for statuses that carry more than one code; selected by `CodedHttpException.code`. */
const CODED_ROWS: Partial<Record<ApiErrorCode, ErrorRow>> = {
  item_on_other_list: ITEM_ON_OTHER_LIST,
  transfer_id_reused: {
    status: 409,
    code: 'transfer_id_reused',
    message: 'The transfer id was already used for another transfer.',
  },
  transfer_conflict: {
    status: 409,
    code: 'transfer_conflict',
    message: 'The source or destination changed since the transfer was shown.',
  },
};

/** An `HTTPException` whose body is chosen by code, for statuses shared by several codes. */
export class CodedHttpException extends HTTPException {
  constructor(
    status: 409,
    public readonly code: ApiErrorCode,
  ) {
    super(status);
  }
}

const ERROR_ROWS: Record<number, ErrorRow> = {
  400: {
    status: 400,
    code: 'validation_failed',
    message: 'Request is invalid.',
  },
  401: {
    status: 401,
    code: 'unauthenticated',
    message: 'Authentication required.',
  },
  403: { status: 403, code: 'forbidden', message: 'Forbidden.' },
  404: { status: 404, code: 'not_found', message: 'Not found.' },
  409: { status: 409, code: 'name_taken', message: 'Name is already in use.' },
  429: { status: 429, code: 'rate_limited', message: 'Too many requests.' },
  500: INTERNAL,
};

export function errorResponse(
  c: Context,
  row: ErrorRow,
  details?: ApiErrorDetail[],
): Response {
  const body: ApiError = {
    error: {
      code: row.code,
      message: row.message,
      ...(details && { details }),
    },
  };
  return c.json(body, row.status);
}

export function forbiddenResponse(c: Context): Response {
  return errorResponse(c, ERROR_ROWS[403]!);
}

const MUTATION_REJECTION_MESSAGES: Record<MoveRejectionCode, string> = {
  BASE_VERSION_EXPIRED:
    'The base item revision is older than retained history.',
  BASE_VERSION_AHEAD: 'The base item revision is newer than the item.',
  MUTATION_ID_REUSED: 'The mutation id was already used for other content.',
  position_conflict: 'The move no longer fits the item.',
};

/** `409` for a rejected item mutation: the stable code plus the authorized current item state. */
export function mutationRejectionResponse(
  c: Context,
  rejection: {
    code: MoveRejectionCode;
    item: ListItem;
    itemRevision: number;
    version: number;
  },
): Response {
  const body: ItemMutationRejection = {
    error: {
      code: rejection.code,
      message: MUTATION_REJECTION_MESSAGES[rejection.code],
    },
    item: rejection.item,
    itemRevision: rejection.itemRevision,
    version: rejection.version,
  };
  return c.json(body, 409);
}

const LIST_MUTATION_REJECTION_MESSAGES: Record<MoveRejectionCode, string> = {
  BASE_VERSION_EXPIRED:
    'The base list revision is older than retained history.',
  BASE_VERSION_AHEAD: 'The base list revision is newer than the list.',
  MUTATION_ID_REUSED: 'The mutation id was already used for other content.',
  position_conflict: 'The move no longer fits the list.',
};

/** `409` for a rejected list mutation: the stable code plus the authorized current list state. */
export function listMutationRejectionResponse(
  c: Context,
  rejection: {
    code: MoveRejectionCode;
    list: ShoppingList;
    listRevision: number;
    version: number;
  },
): Response {
  const body: ListMutationRejection = {
    error: {
      code: rejection.code,
      message: LIST_MUTATION_REJECTION_MESSAGES[rejection.code],
    },
    list: rejection.list,
    listRevision: rejection.listRevision,
    version: rejection.version,
  };
  return c.json(body, 409);
}

/** `409` for a saved name that a live list still contains: lists the names so the UI can show them. */
export function nameInUseResponse(
  c: Context,
  lists: NameInUseList[],
): Response {
  const body: NameInUseError = {
    error: {
      code: 'name_in_use',
      message: 'The name is on a list.',
      details: { code: 'nameInUse', lists },
    },
  };
  return c.json(body, 409);
}

/** `409` for a rename that would put the same name on a list twice: lists those lists. */
export function nameOnListResponse(
  c: Context,
  lists: NameInUseList[],
): Response {
  const body: NameOnListError = {
    error: {
      code: 'name_on_list',
      message: 'The new name is already on a list.',
      details: { code: 'nameOnList', lists },
    },
  };
  return c.json(body, 409);
}

export function unauthenticatedResponse(c: Context): Response {
  return errorResponse(c, ERROR_ROWS[401]!);
}

/** Project-format error for an upstream status (e.g. Better Auth); unknown statuses become 500. */
export function errorResponseForStatus(c: Context, status: number): Response {
  return errorResponse(c, ERROR_ROWS[status] ?? INTERNAL);
}

export function notFoundResponse(c: Context): Response {
  return errorResponse(c, ERROR_ROWS[404]!);
}

/** Hono `onError` handler: fixed code/message per status, never any internal detail. */
export function handleError(err: unknown, c: Context): Response {
  if (err instanceof ValidationError) {
    return errorResponse(c, ERROR_ROWS[400]!, err.details);
  }
  if (err instanceof HTTPException) {
    const row =
      (err instanceof CodedHttpException ? CODED_ROWS[err.code] : undefined) ??
      ERROR_ROWS[err.status] ??
      INTERNAL;
    return errorResponse(
      c,
      row,
      row.status === 400 ? [{ path: '', message: row.message }] : undefined,
    );
  }
  return errorResponse(c, INTERNAL);
}
