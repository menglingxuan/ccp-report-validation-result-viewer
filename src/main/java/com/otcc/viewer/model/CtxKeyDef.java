package com.otcc.viewer.model;

import java.util.List;

import lombok.AllArgsConstructor;
import lombok.Builder;
import lombok.Data;
import lombok.NoArgsConstructor;

/**
 * Dataset-level ctxKey declaration ({@code $root.usedCtxKeyDefs[]}):
 * {@code { name, id, type, rules, def }}.
 *
 * <p>The declaration table is an <b>array</b>: the same dataset may contain several ctxKeys that
 * share a {@code name} but use different {@code id}s (different registries / tenants), which a
 * name-keyed object could not represent. {@code name} is therefore a normal field instead of the map
 * key. Legacy object-form files ({@code { <ctxKey>: { id, type, rules, def } }}) are still accepted by
 * the viewer / validator — the file format version stays the same.</p>
 *
 * <p>{@code rules} holds rule names, not numbers: {@code fmd} (field mapping),
 * {@code cvt} (value conversion), {@code vdt} (final value validation). A single ctxKey can take
 * part in several rules. The per-item hit summary lives in {@link CtxDetail} instead.</p>
 */
@Data
@Builder
@NoArgsConstructor
@AllArgsConstructor
public class CtxKeyDef {
    /** ctxKey name (display + {@code ctxRaw} text). <b>Not unique</b>: two entries may share it with different ids. */
    private String name;
    /** Stable id, referenced by {@code rule.metaCtxs} (id array) and by the item's {@code ctxDtls[].id}. */
    private Integer id;
    /** Ctx origin: {@code builtin} or {@code user}. */
    private String type;
    /** Rule names: subset of {@code fmd} / {@code cvt} / {@code vdt}. */
    private List<String> rules;
    private String def;
}
