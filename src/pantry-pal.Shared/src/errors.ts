/** Stable codes of a `409` item mutation rejection. */
export type ItemMutationRejectionCode =
  | 'BASE_VERSION_EXPIRED'
  | 'BASE_VERSION_AHEAD'
  | 'MUTATION_ID_REUSED';

/** List mutations reject with the same stable codes as item mutations. */
export type ListMutationRejectionCode = ItemMutationRejectionCode;

/**
 * Stable codes of a `409` move rejection: the mutation codes plus `position_conflict`, a move whose
 * destination group changed (favourite or crossed-off state) after the move's base revision.
 */
export type MoveRejectionCode = ItemMutationRejectionCode | 'position_conflict';

export type ApiErrorCode =
  | 'validation_failed'
  | 'unauthenticated'
  | 'forbidden'
  | 'not_found'
  | 'name_taken'
  | 'item_on_other_list'
  | 'transfer_id_reused'
  | 'transfer_conflict'
  | 'name_in_use'
  | 'name_on_list'
  | MoveRejectionCode
  | 'rate_limited'
  | 'internal_error';

export interface ApiErrorDetail {
  path: string;
  message: string;
}

/** A live list that still contains a saved item name. */
export interface NameInUseList {
  id: string;
  name: string;
}

/** Typed details of a `409 name_in_use`: the live lists (sorted by name) that hold the saved name. */
export interface NameInUseDetails {
  code: 'nameInUse';
  lists: NameInUseList[];
}

/** `409` body of `DELETE /api/suggestions/:nameKey` when a live list still contains the name. */
export interface NameInUseError {
  error: {
    code: 'name_in_use';
    message: string;
    details: NameInUseDetails;
  };
}

/** `409` body of `PATCH /api/suggestions/:nameKey` when a list holds both the old and the new name. */
export interface NameOnListError {
  error: {
    code: 'name_on_list';
    message: string;
    details: { code: 'nameOnList'; lists: NameInUseList[] };
  };
}

export interface ApiError {
  error: {
    code: ApiErrorCode;
    message: string;
    details?: ApiErrorDetail[];
  };
}
