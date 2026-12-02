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
  | MoveRejectionCode
  | 'rate_limited'
  | 'internal_error';

export interface ApiErrorDetail {
  path: string;
  message: string;
}

export interface ApiError {
  error: {
    code: ApiErrorCode;
    message: string;
    details?: ApiErrorDetail[];
  };
}
