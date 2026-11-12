package com.otcc.viewer.model;

import java.util.List;

import com.fasterxml.jackson.annotation.JsonInclude;

import lombok.AllArgsConstructor;
import lombok.Builder;
import lombok.Data;
import lombok.NoArgsConstructor;

/**
 * A single field comparison result.
 *
 * <p>Nullable rules ({@code cvtLeft}, {@code cvtRight}, {@code vdt}) are intentionally
 * serialized as JSON {@code null} to match the generator reference.</p>
 */
@Data
@Builder
@NoArgsConstructor
@AllArgsConstructor
public class Field {
    /** Numeric-string id referencing {@code channel.fields}. */
    private String id;
    /** Left side (EO source). */
    private CmpSide cmpLeft;
    /** Right side (AO submitted). */
    private CmpSide cmpRight;
    /** EO value-conversion rule, or {@code null}. */
    private ConversionRule cvtLeft;
    /** AO value-conversion rule, or {@code null}. */
    private ConversionRule cvtRight;
    /** AO final-value validation rule, or {@code null}. */
    private ValidationRule vdt;
    /** {@code PASSED} or {@code FAILED}. */
    private String result;
    /** Remark text (e.g. a difference summary such as {@code value mismatch}). */
    private String remarks;
    /** Result explanation. */
    private String resultText;
    /**
     * Optional alert text (data interface {@code resultAlert}); {@code null} / omitted means "no alert".
     * Serialized only when present (NON_NULL), keeping the payload unchanged for fields without alerts.
     */
    @JsonInclude(JsonInclude.Include.NON_NULL)
    private String resultAlert;
    /** Extra results {@code [{label, value}]}. */
    private List<ExtraResult> resultDetails;
    /**
     * Related print lines, reserved: the viewer renders this field's related log lines from
     * {@code item.logs} (matched by {@code channel} + {@code source} + {@code field}) instead.
     */
    private List<String> prints;
}