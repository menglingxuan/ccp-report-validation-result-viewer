package com.otcc.viewer.model;

import lombok.AllArgsConstructor;
import lombok.Builder;
import lombok.Data;
import lombok.NoArgsConstructor;

/**
 * One entry of {@code item.ctxDtls}: {@code { id, hits }}.
 *
 * <p>Everything else lives in the dataset-level {@code usedCtxKeyDefs} declaration table
 * ({@link CtxKeyDef}): the ctxKey name, origin type, rule names and the raw definition text. The
 * declaration table is an array and is looked up <b>by id</b>, so two ctxKeys that share a name but
 * use different ids stay distinguishable; the name is intentionally not repeated per item (storage).</p>
 *
 * <p>Legacy files keep {@code item.ctxDtls} as an object ({@code { <ctxKey>: { hits } }}) — still
 * readable, no format version bump.</p>
 */
@Data
@Builder
@NoArgsConstructor
@AllArgsConstructor
public class CtxDetail {
    /** Reference to {@link CtxKeyDef#getId()} in the dataset-level declaration table. */
    private Integer id;
    /** Item specific hit summary. */
    private String hits;
}