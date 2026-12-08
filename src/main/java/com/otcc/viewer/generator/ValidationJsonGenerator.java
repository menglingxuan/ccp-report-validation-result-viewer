package com.otcc.viewer.generator;

import com.fasterxml.jackson.annotation.JsonInclude;
import com.fasterxml.jackson.databind.DeserializationFeature;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.fasterxml.jackson.databind.SerializationFeature;
import com.otcc.viewer.model.BatchEntry;
import com.otcc.viewer.model.BatchIndex;
import com.otcc.viewer.model.BatchMeta;
import com.otcc.viewer.model.Channel;
import com.otcc.viewer.model.ChannelFiles;
import com.otcc.viewer.model.CmpSide;
import com.otcc.viewer.model.ConversionRule;
import com.otcc.viewer.model.CtxDetail;
import com.otcc.viewer.model.CtxKeyDef;
import com.otcc.viewer.model.DescriptionEx;
import com.otcc.viewer.model.ExcelFile;
import com.otcc.viewer.model.ExtraResult;
import com.otcc.viewer.model.Field;
import com.otcc.viewer.model.FieldDef;
import com.otcc.viewer.model.FileEntry;
import com.otcc.viewer.model.IgnoreWarning;
import com.otcc.viewer.model.ItemLog;
import com.otcc.viewer.model.ItemSummary;
import com.otcc.viewer.model.ManifestItem;
import com.otcc.viewer.model.Message;
import com.otcc.viewer.model.PlatformIgnore;
import com.otcc.viewer.model.SkippedItem;
import com.otcc.viewer.model.Source;
import com.otcc.viewer.model.UncomparedEntry;
import com.otcc.viewer.model.ValidationConfig;
import com.otcc.viewer.model.ValidationDataset;
import com.otcc.viewer.model.ValidationItem;
import com.otcc.viewer.model.ValidationRule;

import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.time.LocalDate;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.Comparator;
import java.util.HashSet;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Objects;
import java.util.Random;
import java.util.Set;

/**
 * Generator for the {@code report-validation-data} JSON files consumed by the viewer.
 *
 * <p>Implements the latest data interface standard (see the viewer's {@code DATA_SCHEMA.md}):
 * <ul>
 *   <li>single-file mode ({@code mode: "single"}) — one file with all items;</li>
 *   <li>multi-file mode ({@code mode: "multi"}) — a manifest plus one file per item
 *       ({@code data/items/&lt;tradeId&gt;.json}).</li>
 * </ul>
 * Also emits the viewer config, ignore config, batch index and batch metadata.</p>
 */
public final class ValidationJsonGenerator {

    private ValidationJsonGenerator() {
    }

    /** Shared mapper: pretty output, keep nulls (like {@code JSON.stringify}), tolerant reads. */
    public static final ObjectMapper MAPPER = new ObjectMapper()
            .enable(SerializationFeature.INDENT_OUTPUT)
            .setSerializationInclusion(JsonInclude.Include.ALWAYS)
            .disable(DeserializationFeature.FAIL_ON_UNKNOWN_PROPERTIES);

    public static final String[] CHANNEL_NAMES = {"HKTR", "JSFA", "CFTC"};

    /**
     * Stable channel / source ids (identical to {@code public/core.js} presets).
     * They exist only so anchors, internal locators and cross-item association have a
     * key that cannot drift when names change - display, URLs and the ignore config
     * keep using names.
     */
    public static final Map<String, Integer> CHANNEL_IDS = Map.of("HKTR", 1, "JSFA", 2, "CFTC", 3);
    public static final Map<String, Integer> SOURCE_IDS = Map.of("来源渠道 A", 1, "来源渠道 B", 2);

    /**
     * 写入 {@code batch-meta.json#formatVersion} 的 API（数据契约）版本（须与 {@code public/core.js} 的
     * {@code DEFAULT_API_VERSION} 一致）。「查看器允许加载哪些版本」由 {@code config.json} 的
     * {@code compatibleApiVersions} 决定，生成器不参与。
     */
    public static final int API_VERSION = 4;

    /**
     * Field id bases per report channel: field ids are unique dataset-wide (HKTR 1.. / JSFA 21.. /
     * CFTC 41..), so the same field name in two channels never shares an id and
     * {@code sources[].fields[].id} stays unambiguous (see {@code docs/DATA_SCHEMA.md} §3.7).
     */
    public static final Map<String, Integer> FIELD_ID_BASE = Map.of("HKTR", 0, "JSFA", 20, "CFTC", 40);
    public static final String[] PLATFORMS = {"OTC-PLATFORM-A", "OTC-PLATFORM-B", "OTC-PLATFORM-C"};

    private static final Map<String, String> CHANNEL_DESC = Map.of(
            "HKTR", "香港交易资料储存库",
            "JSFA", "日本金融厅",
            "CFTC", "美国商品期货交易委员会");
    private static final Map<String, String> CHANNEL_FORMAT = Map.of(
            "HKTR", "xml", "JSFA", "xml", "CFTC", "csv");

    /** platform -> available product categories (platform/product linkage). */
    private static final Map<String, List<String>> PLATFORM_CATEGORIES = Map.of(
            "OTC-PLATFORM-A", List.of("IR", "CD"),
            "OTC-PLATFORM-B", List.of("IR", "FX"),
            "OTC-PLATFORM-C", List.of("CD", "FX"));

    /** product category -> sub products. */
    private static final Map<String, List<String>> PRODUCT_SUB = Map.of(
            "IR", List.of("IRS", "OIS", "BSW"),
            "CD", List.of("CDS", "CDX"),
            "FX", List.of("FXS", "FXF", "FXO"));

    private static final String[] TYPE_KEYS = {"platformAssertion", "productAssertion", "contextAssertion"};
    private static final String[] ERROR_TYPE_KEYS = {"xpathError", "conversionError", "mappingError", "runtimeError", "bufferError"};
    private static final String[] WARN_LEVELS = {"WARN", "INFO", "NOTICE", "DEBUG"};
    private static final String[] ERR_LEVELS = {"ERROR", "FATAL", "SEVERE"};

    private static final String MULTI_TEXT =
            "第一行备注：交易双方已确认条款，包含特殊字符 <PartyRole id=\"P1\"> & \"quote\" & 'single'。</PartyRole>\n"
                    + "第二行备注：本字段可能包含较长内容，用于验证多行与特殊字符的展示效果。\n"
                    + "第三行备注：配置驱动比较，命中上下文后取得字段对应关系。";

    /** Channel field definitions: {field, target(XPath or CSV field), assertion type, value kind}. */
    private static final Map<String, List<String[]>> FIELD_DEFS = Map.of(
            "HKTR", List.of(
                    new String[]{"tradeId", "/HKTR/Report/Header/TradeDetails/TradeIdentifier/TradeId", "contextAssertion", "id"},
                    new String[]{"reportId", "/HKTR/Report/Header/ReportDetails/ReportIdentifier/ReportId", "contextAssertion", "id"},
                    new String[]{"product", "/HKTR/Report/Product/ProductDetails/ProductIdentifier", "productAssertion", "product"},
                    new String[]{"notional", "/HKTR/Report/Notional/AmountDetails/NotionalValue", "productAssertion", "num"},
                    new String[]{"currency", "/HKTR/Report/Notional/AmountDetails/CurrencyCode", "productAssertion", "code"},
                    new String[]{"tradeDate", "/HKTR/Report/Header/TradeDetails/TradeDate", "contextAssertion", "date"},
                    new String[]{"maturityDate", "/HKTR/Report/Header/TradeDetails/MaturityDate", "contextAssertion", "date"},
                    new String[]{"counterparty", "/HKTR/Report/Counterparty/PartyDetails/PartyName", "contextAssertion", "text"},
                    new String[]{"platform", "/HKTR/Report/Execution/PlatformDetails/PlatformIdentifier", "platformAssertion", "text"},
                    new String[]{"venue", "/HKTR/Report/Execution/VenueDetails/VenueIdentifier", "platformAssertion", "text"},
                    new String[]{"price", "/HKTR/Report/Pricing/PriceDetails/PriceValue", "productAssertion", "num"},
                    new String[]{"quantity", "/HKTR/Report/Pricing/QuantityDetails/QuantityValue", "productAssertion", "num"},
                    new String[]{"remarks", "/HKTR/Report/Header/AdditionalInformation/Remarks", "contextAssertion", "multi"}),
            "JSFA", List.of(
                    new String[]{"tradeId", "/JSFA/Report/Header/TransactionDetails/TradeIdentifier/TradeId", "contextAssertion", "id"},
                    new String[]{"reportId", "/JSFA/Report/Header/ReportDetails/ReportIdentifier/ReportId", "contextAssertion", "id"},
                    new String[]{"product", "/JSFA/Report/Product/ProductDetails/ProductIdentifier", "productAssertion", "product"},
                    new String[]{"notional", "/JSFA/Report/Notional/AmountDetails/NotionalValue", "productAssertion", "num"},
                    new String[]{"currency", "/JSFA/Report/Notional/AmountDetails/CurrencyCode", "productAssertion", "code"},
                    new String[]{"tradeDate", "/JSFA/Report/Header/TransactionDetails/TradeDate", "contextAssertion", "date"},
                    new String[]{"settlementDate", "/JSFA/Report/Header/SettlementDetails/SettlementDate", "contextAssertion", "date"},
                    new String[]{"counterparty", "/JSFA/Report/Counterparty/PartyDetails/PartyName", "contextAssertion", "text"},
                    new String[]{"platform", "/JSFA/Report/Execution/PlatformDetails/PlatformIdentifier", "platformAssertion", "text"},
                    new String[]{"venue", "/JSFA/Report/Execution/VenueDetails/VenueIdentifier", "platformAssertion", "text"},
                    new String[]{"price", "/JSFA/Report/Pricing/PriceDetails/PriceValue", "productAssertion", "num"},
                    new String[]{"quantity", "/JSFA/Report/Pricing/QuantityDetails/QuantityValue", "productAssertion", "num"},
                    new String[]{"remarks", "/JSFA/Report/Header/AdditionalInformation/Remarks", "contextAssertion", "multi"}),
            "CFTC", List.of(
                    new String[]{"tradeId", "trade_id", "contextAssertion", "id"},
                    new String[]{"reportId", "report_id", "contextAssertion", "id"},
                    new String[]{"product", "product_code", "productAssertion", "product"},
                    new String[]{"notional", "notional_amount", "productAssertion", "num"},
                    new String[]{"currency", "ccy", "productAssertion", "code"},
                    new String[]{"tradeDate", "exec_timestamp", "contextAssertion", "date"},
                    new String[]{"maturityDate", "expiration_date", "contextAssertion", "date"},
                    new String[]{"counterparty", "cp_name", "contextAssertion", "text"},
                    new String[]{"platform", "platform_id", "platformAssertion", "text"},
                    new String[]{"venue", "venue_id", "platformAssertion", "text"},
                    new String[]{"price", "price_amt", "productAssertion", "num"},
                    new String[]{"quantity", "qty", "productAssertion", "num"},
                    new String[]{"remarks", "remarks", "contextAssertion", "multi"}));

    private static final String[] WARN_TEXTS = {
            "配置映射缺失：CSV 字段未找到对应 XPath，已跳过",
            "字段格式与映射配置不一致，使用默认校验规则",
            "日期格式异常，已自动规范化处理",
            "空值处理：期望值为空，按容错策略判定通过",
            "关键字段重复，仅保留首条记录"};

    private static final String[] ERR_TEXTS = {
            "XPath 解析失败：节点不存在",
            "类型转换异常：无法转换为数值",
            "映射配置错误：XPath 语法非法",
            "运行时异常：字段比较过程被中断",
            "日志缓冲达到上限，部分日志被丢弃"};

    /* ------------------------------------------------------------------ */
    /*  Dataset                                                           */
    /* ------------------------------------------------------------------ */

    public static ValidationDataset generateDataset() {
        return generateDataset(20240814L);
    }

    /** Generates the single-file dataset ({@code mode: "single"}) with 18 items. */
    public static ValidationDataset generateDataset(long seed) {
        Random rng = new Random(seed);
        List<ValidationItem> items = new ArrayList<>();
        for (int i = 0; i < 18; i++) {
            items.add(generateItem(rng, i));
        }
        return hoistRegistries(ValidationDataset.builder()
                .mode("single")
                .reportEnv("OTCXXX")
                .creationType("sample")
                .skippedItems(buildSkippedItems(rng))
                .usedCtxKeyDefs(buildUsedCtxKeyDefs())
                .items(items)
                .build());
    }

    /**
     * Hoists every definition into the dataset-level declaration tables and leaves only id
     * references inside the items (see {@code docs/DATA_SCHEMA.md} §1/§3.1):
     *
     * <pre>
     * dataset.reportChannelDefs = [ { id, name, desc, format, fieldDefs: [ {id,name,userTag,type} ] } ]
     * dataset.sourceChannelDefs = [ { id, name, format } ]                 // format: csv / xml
     * dataset.usedCtxKeyDefs    = [ { name, id, type, rules, def } ]       // rules: fmd / cvt / vdt
     * item.ctxDtls              = [ { id, hits } ]
     * rule.ctxRaw               = "&lt;ctxKey&gt; and &lt;ctxKey&gt;" | null     // 命中 ctxKey 的原始表达式
     * rule.metaCtxs             = [ id, … ]                          // 命中 ctxKey 的 id 引用
     * item.channels             = [ { id, enabled?, files, sources: [ { id, fields } ] } ]
     * </pre>
     *
     * <p>It also normalises the reference style: {@code warnings} / {@code errors} /
     * {@code uncompared} keep the channel / source <b>names only</b> (ids are redundant there), and
     * {@code cmpLeft} / {@code cmpRight} carry {@code valueSrcFmt} ({@code csv} / {@code xml}).
     * {@code item.logs} and {@code skippedItems} keep their ids (log anchors need them).</p>
     *
     * <p>Definitions that disagree (same id with different names, or a field id with different
     * definitions) are a data error and abort generation: silently keeping the first one would hide
     * a self-contradicting dataset.</p>
     *
     * <p>Channels / sources referenced by {@code skippedItems} are declared as well: the skipped item
     * itself is not part of the dataset, while the contract requires every reference to be declared.</p>
     */
    public static ValidationDataset hoistRegistries(ValidationDataset dataset) {
        List<Channel> channelDefs = new ArrayList<>();
        List<Source> sourceDefs = new ArrayList<>();
        Map<Integer, Channel> chById = new LinkedHashMap<>();
        Map<String, Integer> chIdByName = new LinkedHashMap<>();
        Map<Integer, Source> srcById = new LinkedHashMap<>();
        Map<String, Integer> srcIdByName = new LinkedHashMap<>();
        for (ValidationItem item : dataset.getItems()) {
            for (Channel ch : nullToEmpty(item.getChannels())) {
                String chName = ch.getName() == null ? "" : ch.getName();
                Integer knownChId = chIdByName.get(chName);
                if (knownChId != null && !knownChId.equals(ch.getId())) {
                    throw new IllegalStateException("渠道「" + chName + "」在不同 item 里使用了不同 id："
                            + knownChId + " / " + ch.getId());
                }
                String knownChName = chNameById(chById, ch.getId());
                if (knownChName != null && !knownChName.equals(chName)) {
                    throw new IllegalStateException("渠道 id=" + ch.getId() + " 在不同 item 里指向不同名称："
                            + knownChName + " / " + chName);
                }
                if (knownChName == null) {
                    Channel def = Channel.builder().id(ch.getId()).name(chName)
                            .desc(ch.getDesc()).format(ch.getFormat())
                            .fieldDefs(new ArrayList<>()).build();
                    channelDefs.add(def);
                    chById.put(ch.getId(), def);
                    chIdByName.put(chName, ch.getId());
                }
                // 渠道字段定义注册表（fieldDefs）：取所有 item 的并集；同一字段 id 的定义必须一致。
                Channel defEntry = chById.get(ch.getId());
                Map<String, FieldDef> byFieldId = new LinkedHashMap<>();
                for (FieldDef d : nullToEmpty(defEntry.getFieldDefs())) {
                    byFieldId.put(String.valueOf(d.getId()), d);
                }
                for (FieldDef d : nullToEmpty(ch.getFieldDefs())) {
                    String fid = String.valueOf(d.getId());
                    FieldDef prev = byFieldId.get(fid);
                    if (prev == null) {
                        defEntry.getFieldDefs().add(d);
                        byFieldId.put(fid, d);
                    } else if (!Objects.equals(prev.getName(), d.getName())
                            || !Objects.equals(prev.getUserTag(), d.getUserTag())
                            || !Objects.equals(prev.getType(), d.getType())) {
                        throw new IllegalStateException("渠道「" + chName + "」的字段 id=" + fid
                                + " 定义在不同 item 里不一致");
                    }
                }
                for (Source s : nullToEmpty(ch.getSources())) {
                    String sName = s.getName() == null ? "" : s.getName();
                    Integer knownSrcId = srcIdByName.get(sName);
                    if (knownSrcId != null && !knownSrcId.equals(s.getId())) {
                        throw new IllegalStateException("来源渠道「" + sName + "」在不同渠道里使用了不同 id："
                                + knownSrcId + " / " + s.getId());
                    }
                    String knownSrcName = srcNameById(srcById, s.getId());
                    if (knownSrcName != null && !knownSrcName.equals(sName)) {
                        throw new IllegalStateException("来源渠道 id=" + s.getId() + " 指向不同名称："
                                + knownSrcName + " / " + sName);
                    }
                    if (knownSrcName == null) {
                        // 来源渠道的数据格式 = 该来源比对值侧的格式（cmpLeft.valueSrcFmt；缺省 csv）。
                        String fmt = "csv";
                        for (Field f : nullToEmpty(s.getFields())) {
                            if (f.getCmpLeft() != null && f.getCmpLeft().getValueSrcFmt() != null
                                    && !f.getCmpLeft().getValueSrcFmt().isEmpty()) {
                                fmt = f.getCmpLeft().getValueSrcFmt();
                                break;
                            }
                        }
                        Source def = Source.builder().id(s.getId()).name(sName).format(fmt).build();
                        sourceDefs.add(def);
                        srcById.put(s.getId(), def);
                        srcIdByName.put(sName, s.getId());
                    }
                }
            }
        }
        // skippedItems 引用的渠道 / 来源渠道也要进声明表（被跳过的 item 不在 items 里，
        // 而契约要求「引用 ⊆ 声明」）。
        if (dataset.getSkippedItems() != null) {
            for (SkippedItem s : dataset.getSkippedItems()) {
                if (s.getChannelId() != null && s.getChannel() != null && !s.getChannel().isEmpty()
                        && !chById.containsKey(s.getChannelId())) {
                    Channel def = Channel.builder().id(s.getChannelId()).name(s.getChannel())
                            .fieldDefs(new ArrayList<>()).build();
                    channelDefs.add(def);
                    chById.put(s.getChannelId(), def);
                    chIdByName.put(s.getChannel(), s.getChannelId());
                }
                if (s.getSourceId() != null && s.getSource() != null && !s.getSource().isEmpty()
                        && !srcById.containsKey(s.getSourceId())) {
                    Source def = Source.builder().id(s.getSourceId()).name(s.getSource()).format("csv").build();
                    sourceDefs.add(def);
                    srcById.put(s.getSourceId(), def);
                    srcIdByName.put(s.getSource(), s.getSourceId());
                }
            }
        }
        // ctxKey 命中摘要：item 内只留 { id, hits }（名称 / type / rules / def 定义由生成器写在
        // dataset.usedCtxKeyDefs；名称允许重复，因此一律按 id 引用）。
        for (ValidationItem item : dataset.getItems()) {
            if (item.getCtxDtls() != null) {
                List<CtxDetail> slim = new ArrayList<>();
                for (CtxDetail d : item.getCtxDtls()) {
                    if (d == null) continue;
                    slim.add(CtxDetail.builder().id(d.getId()).hits(d.getHits()).build());
                }
                slim.sort(Comparator.comparing(CtxDetail::getId));
                item.setCtxDtls(slim);
            }
            // 消息段只保留名称（模型里已无 id 字段；这里无需再清理）。
            List<Channel> stripped = new ArrayList<>();
            for (Channel ch : nullToEmpty(item.getChannels())) {
                List<Source> srcs = new ArrayList<>();
                for (Source s : nullToEmpty(ch.getSources())) {
                    srcs.add(Source.builder().id(s.getId()).fields(s.getFields()).build());
                }
                stripped.add(Channel.builder().id(ch.getId()).enabled(ch.getEnabled())
                        .files(ch.getFiles()).sources(srcs).build());
            }
            item.setChannels(stripped);
        }
        channelDefs.sort(Comparator.comparing(Channel::getId));
        sourceDefs.sort(Comparator.comparing(Source::getId));
        return ValidationDataset.builder()
                .mode(dataset.getMode())
                .reportEnv(dataset.getReportEnv())
                .creationType(dataset.getCreationType())
                .reportChannelDefs(channelDefs)
                .sourceChannelDefs(sourceDefs)
                .usedCtxKeyDefs(dataset.getUsedCtxKeyDefs())
                .skippedItems(dataset.getSkippedItems())
                .items(dataset.getItems())
                .build();
    }

    private static String chNameById(Map<Integer, Channel> chById, Integer id) {
        Channel c = id == null ? null : chById.get(id);
        return c == null ? null : c.getName();
    }

    private static String srcNameById(Map<Integer, Source> srcById, Integer id) {
        Source s = id == null ? null : srcById.get(id);
        return s == null ? null : s.getName();
    }

    private static List<Message> concat(List<Message> a, List<Message> b) {
        List<Message> out = new ArrayList<>();
        out.addAll(nullToEmpty(a));
        out.addAll(nullToEmpty(b));
        return out;
    }

    private static <T> List<T> nullToEmpty(List<T> list) {
        return list == null ? List.of() : list;
    }

    private static ValidationItem generateItem(Random rng, int i) {
        String tradeId = "T-20240814-" + (1001 + i);
        String reportDate = "2024-08-" + pad2(10 + i / 3);
        String generatedAt = "2024-08-14 10:23:0" + (i % 10) + ".000";
        double failRate = i == 0 ? 0.0 : (i == 2 ? 0.85 : 0.18);
        String platform = PLATFORMS[i % PLATFORMS.length];

        List<String> cats = PLATFORM_CATEGORIES.get(platform);
        String productCategory = cats.get(i % cats.size());
        List<String> subs = PRODUCT_SUB.get(productCategory);
        String product = subs.get(rng.nextInt(subs.size()));

        String counterpartyItemId = (i / 2 == 5)
                ? ""
                : (i % 2 == 0 ? "T-20240814-" + (1002 + i) : "T-20240814-" + (1000 + i));

        int sourceCount = i == 17 ? 1 : 2;

        List<Channel> channels = new ArrayList<>();
        List<Message> warnings = new ArrayList<>();
        List<Message> errors = new ArrayList<>();
        List<UncomparedEntry> uncompared = new ArrayList<>();
        List<ChannelBuild> channelBuilds = new ArrayList<>();
        List<CtxDetail> ctxDtls = buildCtxDefs(i);
        Map<String, Integer> ctxIdByKey = ctxIdByKey(buildUsedCtxKeyDefs());
        // Enable flag: written as channels[].enabled (the single source of truth).
        List<String> enabledNames = switch (i % 3) {
            case 0 -> List.of("HKTR", "JSFA", "CFTC");
            case 1 -> List.of("HKTR", "JSFA");
            default -> List.of("HKTR", "CFTC");
        };
        for (String chName : CHANNEL_NAMES) {
            List<String[]> fieldsDef = fieldDefsForItem(i, chName);
            ChannelBuild built = buildChannel(chName, tradeId, reportDate, rng, failRate, fieldsDef, sourceCount,
                    ctxIdByKey, enabledNames.contains(chName));
            channels.add(built.channel);
            warnings.addAll(built.warnings);
            errors.addAll(built.errors);
            uncompared.addAll(built.uncompared);
            channelBuilds.add(built);
        }
        uncompared.addAll(buildGlobalUncompared(rng));

        return ValidationItem.builder()
                .tradeId(tradeId)
                .reportDate(reportDate)
                .generatedAt(generatedAt)
                .platform(platform)
                .product(product)
                .productCategory(productCategory)
                .counterpartyItemId(counterpartyItemId)
                .platformOriTradeId("PT-" + tradeId.substring(2))
                .platformOriTradeDealId("PD-" + tradeId.substring(2))
                .ctxDtls(ctxDtls)
                .channels(channels)
                .warnings(warnings)
                .errors(errors)
                .uncompared(uncompared)
                .logs(buildOverviewLogs(tradeId, reportDate, channels, channelBuilds))
                .build();
    }

    /* ------------------------------------------------------------------ */
    /*  Field registry                                                    */
    /* ------------------------------------------------------------------ */

    private static final class FieldRegistry {
        final List<FieldDef> registry;
        final Map<String, String> nameToId;

        FieldRegistry(List<FieldDef> registry, Map<String, String> nameToId) {
            this.registry = registry;
            this.nameToId = nameToId;
        }
    }

    /**
     * Builds the per-report-channel field definitions ({@code reportChannelDefs[].fieldDefs}).
     * Ids are unique dataset-wide: every report channel gets its own id range (HKTR 1.. / JSFA 21.. /
     * CFTC 41..), so the same field name in two channels never shares an id and the
     * {@code sources[].fields[].id} references stay unambiguous.
     */
    private static FieldRegistry buildChannelFieldRegistry(String chName, List<String[]> fieldsDef) {
        List<FieldDef> registry = new ArrayList<>();
        Map<String, String> nameToId = new LinkedHashMap<>();
        int base = FIELD_ID_BASE.getOrDefault(chName, 0);
        for (String[] def : fieldsDef) {
            String id = String.valueOf(base + registry.size() + 1);
            nameToId.put(def[0], id);
            registry.add(FieldDef.builder().id(id).name(def[0]).userTag(def[2]).type(def[3]).build());
        }
        return new FieldRegistry(registry, nameToId);
    }

    /** Per-item field set: drop fields by {@code i % 4} to vary each item's registry. */
    private static List<String[]> fieldDefsForItem(int itemIndex, String chName) {
        List<String[]> base = FIELD_DEFS.get(chName);
        int m = itemIndex % 4;
        List<String> drop = m == 1 ? List.of("venue")
                : m == 2 ? List.of("venue", "quantity")
                : m == 3 ? List.of("price", "remarks")
                : List.of();
        List<String[]> out = new ArrayList<>();
        for (String[] def : base) {
            if (!drop.contains(def[0])) {
                out.add(def);
            }
        }
        return out;
    }

    /* ------------------------------------------------------------------ */
    /*  Channel                                                           */
    /* ------------------------------------------------------------------ */

    private static final class ChannelBuild {
        final Channel channel;
        final List<Message> warnings;
        final List<Message> errors;
        final List<UncomparedEntry> uncompared;
        final List<ItemLog> logs;
        /** Field-scoped log lines of this channel ({@code scope == "field"}), in source/field order. */
        final List<ItemLog> fieldLogs;

        ChannelBuild(Channel channel, List<Message> warnings, List<Message> errors,
                     List<UncomparedEntry> uncompared, List<ItemLog> logs, List<ItemLog> fieldLogs) {
            this.channel = channel;
            this.warnings = warnings;
            this.errors = errors;
            this.uncompared = uncompared;
            this.logs = logs;
            this.fieldLogs = fieldLogs;
        }
    }

    private static ChannelBuild buildChannel(String chName, String tradeId, String reportDate,
                                             Random rng, double failRate,
                                             List<String[]> fieldsDef, int sourceCount,
                                             Map<String, Integer> ctxIdByKey, boolean enabled) {
        int chId = channelId(chName);
        // 字段 id 必须跨 item 稳定：登记表按渠道的**全量**字段名单编号，每个 item 只是引用其中
        // 的一个子集（若按子集编号，同一字段名在不同 item 里会拿到不同 id，登记表就无法归一）。
        FieldRegistry fr = buildChannelFieldRegistry(chName, FIELD_DEFS.getOrDefault(chName, fieldsDef));
        boolean csv = "csv".equals(CHANNEL_FORMAT.get(chName));
        String p = chName.toLowerCase();
        List<String> mapPool = List.of(
                p + ".ctx.default",
                p + ".ctx.v2",
                p + ".ctx.v3",
                p + ".ctx.extended.production.region.east.v2024.latest");
        List<String> convPool = List.of(p + ".ctx.conv.default", p + ".ctx.conv.v2");
        List<String> valPool = List.of(p + ".ctx.val.default", p + ".ctx.val.v2");

        String ext = csv ? ".csv" : ".xml";
        String eoNameA = p + "_srcA_" + tradeId + ".csv";
        String eoNameB = p + "_srcB_" + tradeId + ".csv";
        String aoNameA = chName.toUpperCase() + "_" + tradeId + "_001" + ext;
        String aoNameB = chName.toUpperCase() + "_" + tradeId + "_002" + ext;

        List<FileEntry> eo = sourceCount == 1
                ? List.of(fileEntry(eoNameA, "eo"))
                : List.of(fileEntry(eoNameA, "eo"), fileEntry(eoNameB, "eo"));
        List<FileEntry> ao = sourceCount == 1
                ? List.of(fileEntry(aoNameA, "ao"))
                : List.of(fileEntry(aoNameA, "ao"), fileEntry(aoNameB, "ao"));
        // Extra input files (optional, shown as EX in the viewer): same shape as eo / ao.
        String otherNameA = p + "_ref_" + tradeId + ".csv";
        List<FileEntry> other = List.of(fileEntry(otherNameA, "other"));
        ChannelFiles files = ChannelFiles.builder()
                .eo(eo)
                .ao(ao)
                .other(other)
                .excel(ExcelFile.builder().file("mapping.xlsx").sheet(chName).path("data/excel/mapping.xlsx").build())
                .build();

        List<Integer> sourceIndexes = sourceCount == 1 ? List.of(1) : List.of(1, 2);
        List<Source> sources = new ArrayList<>();
        // 记录各来源渠道中 FAILED 的字段名，供错误消息只关联到实际失败字段。
        List<FailedBySource> failedBySource = new ArrayList<>();
        // Field-scoped log lines of this channel (scope=field): kept in source/field order so they can be
        // appended to item.logs right after the channel-level logs of the same channel. They are the only
        // place field-scoped lines live: the field entries themselves carry no logs.
        List<ItemLog> fieldLogs = new ArrayList<>();
        for (int sn : sourceIndexes) {
            List<Field> fields = new ArrayList<>();
            List<String> failedFields = new ArrayList<>();
            int idx = 0;
            for (String[] def : fieldsDef) {
                FieldBuild fb = buildField(chName, def, idx, sn, csv, tradeId, rng, failRate,
                        fr.nameToId, mapPool, convPool, valPool, ctxIdByKey);
                fields.add(fb.field);
                fieldLogs.addAll(fb.logs);
                if ("FAILED".equals(fb.field.getResult())) {
                    failedFields.add(def[0]);
                }
                idx++;
            }
            String srcName = "来源渠道 " + (sn == 1 ? "A" : "B");
            sources.add(Source.builder().id(sourceId(srcName)).name(srcName).fields(fields).build());
            failedBySource.add(new FailedBySource(srcName, failedFields));
        }

        Channel channel = Channel.builder()
                .id(chId)
                .name(chName)
                .enabled(enabled ? null : Boolean.FALSE)
                .desc(CHANNEL_DESC.get(chName))
                .format(CHANNEL_FORMAT.get(chName))
                .files(files)
                .fieldDefs(fr.registry)
                .sources(sources)
                .build();

        List<String> sourceNames = sources.stream().map(Source::getName).toList();
        return new ChannelBuild(
                channel,
                buildMessages(rng, chName, fieldsDef, failedBySource),
                buildErrorMessages(rng, chName, failedBySource),
                buildUncompared(chName, sourceNames, rng, fieldsDef, csv ? 2 : 1),
                buildChannelLogs(chName, chId, files),
                fieldLogs);
    }

    /** Channel id: preset table, falling back to a stable 1-based index. */
    private static int channelId(String chName) {
        Integer id = CHANNEL_IDS.get(chName);
        if (id != null) {
            return id;
        }
        for (int i = 0; i < CHANNEL_NAMES.length; i++) {
            if (CHANNEL_NAMES[i].equals(chName)) {
                return i + 1;
            }
        }
        return 0;
    }

    /** Source id: preset table (ids only need to be unique within their channel). */
    private static int sourceId(String srcName) {
        Integer id = SOURCE_IDS.get(srcName);
        return id != null ? id : 0;
    }

    /** A built field plus its field-scoped log lines (the latter only ever go into {@code item.logs}). */
    private record FieldBuild(Field field, List<ItemLog> logs) {}

    private static FieldBuild buildField(String chName, String[] def, int idx, int sn, boolean csv,
                                    String tradeId, Random rng, double failRate,
                                    Map<String, String> nameToId, List<String> mapPool,
                                    List<String> convPool, List<String> valPool,
                                    Map<String, Integer> ctxIdByKey) {
        String f = def[0];
        String rawTarget = def[1];
        String k = def[3];

        String eo = genValue(k, rng);
        boolean failed = rng.nextDouble() < failRate;
        String ao = failed ? mutateValue(eo, k, rng) : eo;

        // Hit contexts: one mapping ctx always, conversion/validation/extras appended by probability.
        List<String> ctx = new ArrayList<>();
        ctx.add(pick(mapPool, rng));
        if (rng.nextDouble() < 0.7) {
            addUnique(ctx, pick(convPool, rng));
        }
        if (rng.nextDouble() < 0.7) {
            addUnique(ctx, pick(valPool, rng));
        }
        if (rng.nextDouble() < 0.3) {
            addUnique(ctx, pick(mapPool, rng));
        }

        String result = failed ? "FAILED" : "PASSED";
        String note = failed ? noteFor(k) : "";
        if (!note.isEmpty() && rng.nextDouble() < 0.3) {
            note += "\n详情：期望值与实际值存在差异，可能由来源数据更新或报送数据延迟导致。\n建议核对上游系统该字段的最新取值，确认差异是否为业务允许范围。";
        }
        String resultNote = failed ? ("比对未通过：" + note) : "比对通过";
        // resultAlert（告警补充说明，与 resultText 同级）：只为部分失败字段生成，其余为 null（序列化时省略）。
        // 注意：不额外消耗 rng，保证与 JS 生成器 / 既有样例数据的随机序列一致。
        String resultAlert = null;
        if (failed && "multi".equals(k)) {
            resultAlert = "该字段为多行文本，已按原样比较。\n请确认换行符（CRLF/LF）与特殊字符（< > & \" '）在报送侧未被转义。";
        } else if (failed && note.contains("详情：")) {
            resultAlert = "上游系统该字段可能在批次执行后才更新，建议复核数据口径后再确认差异。";
        }

        boolean eoConverted = rng.nextDouble() < convProb(k);
        String eoUnconverted = eoConverted ? genUnconverted(eo, k) : null;
        List<String> convCtxs = eoConverted ? pickCtx(convPool, rng) : null;
        String convValue = eoConverted ? convRuleFor(k, rng) : null;

        boolean aoConverted = rng.nextDouble() < 0.4;
        List<String> aoConvCtxs = aoConverted ? pickCtx(convPool, rng) : null;
        String aoConvValue = aoConverted ? convRuleFor(k, rng) : null;
        String aoUnconverted = aoConverted ? genUnconverted(ao, k) : null;

        boolean hasValidation = rng.nextDouble() < 0.75;
        List<String> valCtxs = hasValidation ? pickCtx(valPool, rng) : null;
        String valValue = hasValidation ? valRuleFor(k, rng) : null;

        boolean isSample = "T-20240814-1001".equals(tradeId) && "HKTR".equals(chName) && idx == 0;
        String excelMapping = genExcelMapping(rawTarget, ctx, isSample);
        String excelConversionRule = genExcelRuleText(convValue, ctx, isSample);
        String excelValidationRule = genExcelRuleText(valValue, ctx, isSample);

        // EO side is a source CSV field; its "el" is derived from the field name.
        String eoCol = "src_" + f;
        String eoMapping = genExcelMapping(eoCol, ctx, isSample);

        List<ExtraResult> resultDetails = new ArrayList<>();
        if (eoConverted && eoUnconverted != null) {
            resultDetails.add(ExtraResult.builder().label("期望值 (EO, Unconverted)").value(eoUnconverted).build());
        }

        List<String> mapCtxs = filterMapCtxs(ctx);
        List<Integer> mapCtxIds = toIds(mapCtxs, ctxIdByKey);
        List<Integer> convCtxIds = toIds(convCtxs, ctxIdByKey);
        List<Integer> aoConvCtxIds = toIds(aoConvCtxs, ctxIdByKey);
        List<Integer> valCtxIds = toIds(valCtxs, ctxIdByKey);

        CmpSide cmpLeft = CmpSide.builder()
                .value(eo).ctxRaw(ctxExpr(mapCtxs)).metaCtxs(mapCtxIds)
                .elRaw(eoMapping).el(eoCol).valueSrcFmt("csv").build();
        CmpSide cmpRight = CmpSide.builder()
                .value(ao).ctxRaw(ctxExpr(mapCtxs)).metaCtxs(mapCtxIds)
                .elRaw(excelMapping).el(rawTarget).valueSrcFmt(csv ? "csv" : "xml").build();

        ConversionRule cvtLeft = convCtxs == null ? null : ConversionRule.builder()
                .ctxRaw(ctxExpr(convCtxs)).metaCtxs(convCtxIds)
                .el(convValue).elRaw(excelConversionRule).raw(eoUnconverted).build();
        ConversionRule cvtRight = aoConvCtxs == null ? null : ConversionRule.builder()
                .ctxRaw(ctxExpr(aoConvCtxs)).metaCtxs(aoConvCtxIds)
                .el(aoConvValue).elRaw(genExcelRuleText(aoConvValue, ctx, isSample)).raw(aoUnconverted).build();
        ValidationRule vdt = valCtxs == null ? null : ValidationRule.builder()
                .ctxRaw(ctxExpr(valCtxs)).metaCtxs(valCtxIds)
                .el(valValue).elRaw(excelValidationRule).build();

        List<String> prints = buildPrints(f, rawTarget, ctx, chName, "来源渠道 " + (sn == 1 ? "A" : "B"),
                eo, ao, result, note, csv ? "CSV字段" : "XPath");
        List<ItemLog> fieldLogs = buildFieldLogs(f, nameToId.get(f), channelId(chName),
                sourceId("来源渠道 " + (sn == 1 ? "A" : "B")), rawTarget, ctx, chName,
                "来源渠道 " + (sn == 1 ? "A" : "B"), eo, ao, result, note,
                csv ? "CSV字段" : "XPath", sn, idx);

        Field field = Field.builder()
                .id(nameToId.get(f))
                .cmpLeft(cmpLeft)
                .cmpRight(cmpRight)
                .cvtLeft(cvtLeft)
                .cvtRight(cvtRight)
                .vdt(vdt)
                .result(result)
                .remarks(note)
                .resultText(resultNote)
                .resultAlert(resultAlert)
                .resultDetails(resultDetails)
                .prints(prints)
                .build();
        return new FieldBuild(field, fieldLogs);
    }

    private static List<Message> buildMessages(Random rng, String chName, List<String[]> fieldsDef,
                                               List<FailedBySource> failedBySource) {
        int count = 2 + rng.nextInt(4);
        // 所有存在失败字段的来源渠道：用于让部分警告关联到失败字段（与错误叠加）。
        List<FailedBySource> failedSrcs = new ArrayList<>();
        if (failedBySource != null) {
            for (FailedBySource s : failedBySource) {
                if (!s.failedFields.isEmpty()) {
                    failedSrcs.add(s);
                }
            }
        }
        List<Message> msgs = new ArrayList<>();
        // 来源渠道只能从该渠道**实际存在**的来源里挑：否则消息会引用不存在的来源渠道
        // （旧的 enabledChannels 时代这种悬空引用无法被发现，现在 id 引用校验会直接报错）。
        List<String> srcPool = new ArrayList<>();
        if (failedBySource != null) {
            for (FailedBySource s : failedBySource) {
                srcPool.add(s.name);
            }
        }
        java.util.function.Supplier<String> pickSource = () -> srcPool.isEmpty()
                ? ""
                : srcPool.get(rng.nextInt(srcPool.size()));
        for (int i = 0; i < count; i++) {
            String base = WARN_TEXTS[rng.nextInt(WARN_TEXTS.length)];
            String text = rng.nextDouble() < 0.2
                    ? base + "\n详情：该字段的映射配置可能缺失或与当前 context 不匹配。\n建议检查映射表对应 sheet 的配置，确认 XPath 与命中的 context 是否正确，并核对字段类型。"
                    : base;
            String field = "";
            String source;
            if (i == 0 && !failedSrcs.isEmpty()) {
                // 首条警告固定关联到第一个失败字段（与首条错误同字段），保证该失败字段同时有警告+错误。
                FailedBySource src = failedSrcs.get(0);
                field = src.failedFields.get(0);
                source = src.name;
            } else if (rng.nextDouble() < 0.8) {
                // 约一半警告关联到失败字段（与错误叠加），其余为随机字段。
                if (!failedSrcs.isEmpty() && rng.nextDouble() < 0.5) {
                    FailedBySource src = failedSrcs.get(rng.nextInt(failedSrcs.size()));
                    field = src.failedFields.get(rng.nextInt(src.failedFields.size()));
                    source = src.name;
                } else {
                    field = fieldsDef.get(rng.nextInt(fieldsDef.size()))[0];
                    source = rng.nextDouble() < 0.25 ? "" : pickSource.get();
                }
            } else {
                // 渠道级警告：部分来源渠道为空（模拟来源信息缺失的样例数据）。
                source = rng.nextDouble() < 0.25 ? "" : pickSource.get();
            }
            msgs.add(Message.builder()
                    .scope(field.isEmpty() ? "channel" : "field")
                    .source(source)
                    .channel(chName)
                    .type(TYPE_KEYS[rng.nextInt(TYPE_KEYS.length)])
                    .level(WARN_LEVELS[rng.nextInt(WARN_LEVELS.length)])
                    .text(text)
                    .field(field)
                    .build());
        }
        return msgs;
    }

    /** 来源渠道及其 FAILED 字段名集合。 */
    private record FailedBySource(String name, List<String> failedFields) {
    }

    /**
     * 错误只关联到实际失败的字段：failedBySource 收集各来源渠道中 FAILED 的字段名。
     * 当整个渠道没有任何失败字段（即该渠道 / item 结果为 PASSED）时不产生任何错误。
     */
    private static List<Message> buildErrorMessages(Random rng, String chName, List<FailedBySource> failedBySource) {
        List<FailedBySource> withFailures = new ArrayList<>();
        for (FailedBySource s : failedBySource) {
            if (!s.failedFields.isEmpty()) {
                withFailures.add(s);
            }
        }
        if (withFailures.isEmpty()) {
            return List.of();
        }
        int count = 2 + rng.nextInt(4);
        List<Message> msgs = new ArrayList<>();
        for (int i = 0; i < count; i++) {
            FailedBySource src;
            String field;
            if (i == 0) {
                // 首条错误固定关联到第一个失败字段，保证与首条警告叠加（同一失败字段同时有警告+错误）。
                src = withFailures.get(0);
                field = src.failedFields.get(0);
            } else {
                src = withFailures.get(rng.nextInt(withFailures.size()));
                // 大部分错误关联到具体失败字段；少数为渠道级错误（无字段归属）。
                field = rng.nextDouble() < 0.8 ? src.failedFields.get(rng.nextInt(src.failedFields.size())) : "";
            }
            String base = ERR_TEXTS[rng.nextInt(ERR_TEXTS.length)];
            String text = rng.nextDouble() < 0.2
                    ? base + "\n详情：该字段的映射配置可能缺失或与当前 context 不匹配。\n建议检查映射表对应 sheet 的配置，确认 XPath 与命中的 context 是否正确，并核对字段类型。"
                    : base;
            // 字段级错误必须携带失败字段所在的来源渠道；渠道级错误偶尔来源为空（模拟缺失）。
            String source = field.isEmpty() ? (rng.nextDouble() < 0.3 ? "" : src.name) : src.name;
            msgs.add(Message.builder()
                    .scope(field.isEmpty() ? "channel" : "field")
                    .source(source)
                    .channel(chName)
                    .type(ERROR_TYPE_KEYS[rng.nextInt(ERROR_TYPE_KEYS.length)])
                    .level(ERR_LEVELS[rng.nextInt(ERR_LEVELS.length)])
                    .text(text)
                    .field(field)
                    .build());
        }
        return msgs;
    }

    private static List<UncomparedEntry> buildUncompared(String chName, List<String> sourceNames, Random rng, List<String[]> fieldsDef, int type) {
        List<UncomparedEntry> list = new ArrayList<>();
        int n = rng.nextInt(2);
        for (int i = 0; i < n; i++) {
            String[] d = fieldsDef.get(rng.nextInt(fieldsDef.size()));
            String source = (!sourceNames.isEmpty() && rng.nextDouble() < 0.5) ? sourceNames.get(rng.nextInt(sourceNames.size())) : null;
            String note;
            if (rng.nextDouble() < 0.35) {
                note = type == 1
                        ? "未在映射配置中匹配到对应 CSV 字段\n详情：Excel 映射配置中未找到与该 XPath 对应的条目，可能因 context 定义变化导致。\n请检查映射表并确认该 XPath 是否仍需要参与比较。"
                        : "未在映射配置中匹配到对应来源字段\n详情：Excel 映射配置中未找到与该 AO CSV 字段对应的条目，可能因 context 定义变化导致。\n请检查映射表并确认该 CSV 字段是否仍需要参与比较。";
            } else {
                note = type == 1 ? "未在映射配置中匹配到对应 CSV 字段" : "未在映射配置中匹配到对应来源字段";
            }
            list.add(UncomparedEntry.builder().type(type).channel(chName)
                    .source(source)
                    .value(d[1]).note(note).build());
        }
        return list;
    }

    /** 全局未比较条目：channel=null、source=null（未关联到具体报告渠道）。 */
    private static List<UncomparedEntry> buildGlobalUncompared(Random rng) {
        List<UncomparedEntry> list = new ArrayList<>();
        if (rng.nextDouble() < 0.5) {
            String[] vals = {"/Common/Header/TradeId", "/Common/Header/DealId", "/Common/Header/ReportDate"};
            list.add(UncomparedEntry.builder()
                    .type(rng.nextDouble() < 0.5 ? 1 : 2)
                    .channel(null)
                    .source(null)
                    .value(vals[rng.nextInt(vals.length)])
                    .note("未在任一报告渠道的映射配置中匹配到对应字段")
                    .build());
        }
        return list;
    }

    private static List<SkippedItem> buildSkippedItems(Random rng) {
        List<SkippedItem> list = new ArrayList<>();
        String[] srcNames = {"来源渠道 A", "来源渠道 B"};
        int n = 2 + rng.nextInt(3);
        for (int i = 0; i < n; i++) {
            String channel = rng.nextDouble() < 0.6 ? CHANNEL_NAMES[rng.nextInt(CHANNEL_NAMES.length)] : null;
            String source = (channel != null && rng.nextDouble() < 0.7) ? srcNames[rng.nextInt(srcNames.length)] : null;
            String reason;
            if (channel == null) reason = "未在任一报告渠道中找到对应记录，该 item 未能参与比较。";
            else if (source == null) reason = "在 " + channel + " 渠道中未找到该 item 的对应记录，已跳过该渠道的比较。";
            else reason = "在 " + channel + " 渠道的 " + source + " 中未找到该 item 的对应记录，已跳过该来源渠道的比较。";
            if (rng.nextDouble() < 0.35) {
                reason += "\n详情：该 item 在来源 CSV 与报送 XML 中均未出现对应记录，可能因数据采集或报送延迟导致。\n建议核对上游系统是否已产生该 item 的数据。";
            }
            list.add(SkippedItem.builder()
                    .itemId("T-20240810-0" + (91 + i))
                    .channel(channel)
                    .channelId(channel == null ? null : CHANNEL_IDS.get(channel))
                    .source(source)
                    .sourceId(source == null ? null : SOURCE_IDS.get(source))
                    .reason(reason)
                    .build());
        }
        return list;
    }

    private static List<ItemLog> buildChannelLogs(String chName, int chId, ChannelFiles files) {
        String t = "2024-08-14 10:23:0";
        // 日志行只写**渠道 / 来源渠道 id**（不写名称）：名称由查看器加载时按 id 从顶层声明表补回；
        // text 里的 `[渠道名]` 只是展示内容，不承载任何数据（见 docs/DATA_SCHEMA.md §3）。
        return List.of(
                ItemLog.builder().scope("channel").channelId(chId).field(null)
                        .text(t + "0.200 INFO  [" + chName + "] 读取报送文件 " + joinNames(files.getAo())).build(),
                ItemLog.builder().scope("channel").channelId(chId).field(null)
                        .text(t + "0.300 INFO  [" + chName + "] 应用映射配置 " + files.getExcel().getFile()
                                + " [sheet: " + files.getExcel().getSheet() + "]").build(),
                ItemLog.builder().scope("channel").channelId(chId).field(null)
                        .text(t + "0.400 INFO  [" + chName + "] 完成字段比较，渠道结果已生成").build());
    }

    /**
     * Item-level log lines: overview ({@code scope=item}) → per-channel step lines ({@code scope=channel})
     * → for every channel its own logs followed by its field-scoped logs ({@code scope=field}).
     * Channel / source names are intentionally **not** written: only the stable ids are.
     */
    private static List<ItemLog> buildOverviewLogs(String tradeId, String reportDate,
                                                   List<Channel> channels, List<ChannelBuild> channelBuilds) {
        List<ItemLog> lines = new ArrayList<>();
        lines.add(ItemLog.builder().scope("item")
                .text("2024-08-14 10:23:00.100 INFO  开始比较 item=" + tradeId + "，报告日期=" + reportDate).build());
        lines.add(ItemLog.builder().scope("item")
                .text("2024-08-14 10:23:00.120 INFO  加载映射配置 mapping.xlsx（" + channels.size() + " 个报告渠道）").build());
        lines.add(ItemLog.builder().scope("item")
                .text("2024-08-14 10:23:00.140 INFO  初始化逐渠道执行器（" + String.join(" / ", CHANNEL_NAMES) + "）").build());
        for (int i = 0; i < 60; i++) {
            Channel ch = channels.get(i % channels.size());
            String ms = String.valueOf(100 + i * 7);
            lines.add(ItemLog.builder().scope("channel").channelId(ch.getId())
                    .text("2024-08-14 10:23:" + pad2(i) + "." + ms + " INFO  [" + ch.getName() + "] 执行字段比较步骤 "
                            + (i + 1) + "：读取 " + fileEntryName(ch.getFiles().getEo().get(0))
                            + " 与 " + fileEntryName(ch.getFiles().getAo().get(0)) + "，逐字段校验映射关系。").build());
        }
        lines.add(ItemLog.builder().scope("item")
                .text("2024-08-14 10:24:00.000 INFO  比较完成，结果已生成").build());
        for (ChannelBuild g : channelBuilds) {
            lines.addAll(g.logs);
            lines.addAll(g.fieldLogs);
        }
        return lines;
    }

    /**
     * Item-level ctx hit summaries: {@code [{ id, hits }]}.
     * The definitions themselves (name / type / rules / def) are dataset level and are built once by
     * {@link #buildUsedCtxKeyDefs()} - they are not repeated per item.
     */
    private static List<CtxDetail> buildCtxDefs(int itemIndex) {
        int seed = itemIndex;
        List<CtxDetail> defs = new ArrayList<>();
        for (CtxKeyDef key : buildUsedCtxKeyDefs()) {
            defs.add(CtxDetail.builder().id(key.getId()).hits(ctxHitsOf(key.getName(), seed)).build());
        }
        return defs;
    }

    /** Per-item hit summary text per ctxKey name (the item specific part of {@code ctxDtls}). */
    private static String ctxHitsOf(String name, int seed) {
        if (name.endsWith(".ctx.default")) return "命中 " + (3 + seed % 3) + " 个映射条目（EO 2 / AO 1）";
        if (name.endsWith(".ctx.v2")) return "命中 " + (2 + seed % 2) + " 个映射条目（EO 1 / AO 1）";
        if (name.endsWith(".ctx.v3")) return "命中 " + (1 + seed % 2) + " 个映射条目（EO 1 / AO 0）";
        if (name.endsWith(".ctx.extended.production.region.east.v2024.latest")) return "命中 " + (4 + seed % 2) + " 个映射条目（EO 2 / AO 2）";
        if (name.endsWith(".ctx.conv.default")) return "命中 " + (2 + seed % 2) + " 个转换规则（@trim / @toUpper 等）";
        if (name.endsWith(".ctx.conv.v2")) return "命中 " + (1 + seed % 2) + " 个转换规则";
        if (name.endsWith(".ctx.val.default")) return "命中 " + (3 + seed % 3) + " 个校验规则（枚举/正则/非空）";
        if (name.endsWith(".ctx.val.v2")) return "命中 " + (2 + seed % 2) + " 个校验规则";
        return null;
    }

    /**
     * Dataset-level ctxKey declarations of the ctxKeys actually used by the items
     * ({@code $root.usedCtxKeyDefs}): {@code [{ name, id, type, rules, def }]};
     * {@code rules} uses rule names ({@code fmd} field mapping / {@code cvt} conversion /
     * {@code vdt} validation). Names may repeat (ids are unique) - the array form is what makes
     * that representable.
     */
    public static List<CtxKeyDef> buildUsedCtxKeyDefs() {
        List<CtxKeyDef> defs = new ArrayList<>();
        int id = 1;
        for (String chName : CHANNEL_NAMES) {
            String p = chName.toLowerCase();
            defs.add(CtxKeyDef.builder().name(p + ".ctx.default").id(id++).type("builtin").rules(List.of("fmd"))
                    .def(chName + " 默认上下文（标准报送场景）").build());
            defs.add(CtxKeyDef.builder().name(p + ".ctx.v2").id(id++).type("builtin").rules(List.of("fmd"))
                    .def(chName + " v2 上下文（2024 新版映射）").build());
            defs.add(CtxKeyDef.builder().name(p + ".ctx.v3").id(id++).type("builtin").rules(List.of("fmd"))
                    .def(chName + " v3 上下文（最新版映射）").build());
            defs.add(CtxKeyDef.builder().name(p + ".ctx.extended.production.region.east.v2024.latest")
                    .id(id++).type("user").rules(List.of("fmd"))
                    .def(chName + " 扩展上下文（生产·东部区域·2024 最新）").build());
            defs.add(CtxKeyDef.builder().name(p + ".ctx.conv.default").id(id++).type("builtin").rules(List.of("cvt"))
                    .def(chName + " 值转换默认上下文（EO 归一化）").build());
            defs.add(CtxKeyDef.builder().name(p + ".ctx.conv.v2").id(id++).type("builtin").rules(List.of("cvt"))
                    .def(chName + " 值转换 v2 上下文").build());
            defs.add(CtxKeyDef.builder().name(p + ".ctx.val.default").id(id++).type("builtin").rules(List.of("vdt"))
                    .def(chName + " 终值校验默认上下文").build());
            defs.add(CtxKeyDef.builder().name(p + ".ctx.val.v2").id(id++).type("builtin").rules(List.of("vdt"))
                    .def(chName + " 终值校验 v2 上下文").build());
        }
        return defs;
    }

    /* ------------------------------------------------------------------ */
    /*  Value helpers                                                     */
    /* ------------------------------------------------------------------ */

    private static String pick(List<String> pool, Random rng) {
        return pool.get(rng.nextInt(pool.size()));
    }

    private static List<String> pickCtx(List<String> pool, Random rng) {
        List<String> out = new ArrayList<>();
        int n = rng.nextDouble() < 0.4 ? 2 : 1;
        for (int i = 0; i < n; i++) {
            String c = pool.get(rng.nextInt(pool.size()));
            if (!out.contains(c)) {
                out.add(c);
            }
        }
        return out;
    }

    private static void addUnique(List<String> list, String value) {
        if (!list.contains(value)) {
            list.add(value);
        }
    }

    private static Map<String, Integer> ctxIdByKey(List<CtxKeyDef> defs) {
        Map<String, Integer> m = new LinkedHashMap<>();
        // 名称允许重复（同名不同 id）：按名索引时只保留第一条，生成器的规则引用都用第一条。
        for (CtxKeyDef d : defs) {
            m.putIfAbsent(d.getName(), d.getId());
        }
        return m;
    }

    private static List<Integer> toIds(List<String> keys, Map<String, Integer> ctxIdByKey) {
        if (keys == null) return List.of();
        List<Integer> out = new ArrayList<>();
        for (String k : keys) {
            Integer id = ctxIdByKey.get(k);
            if (id != null) out.add(id);
        }
        return out;
    }

    private static String ctxExpr(List<String> keys) {
        return keys == null || keys.isEmpty() ? null : String.join(" and ", keys);
    }

    private static List<String> filterMapCtxs(List<String> ctx) {
        List<String> out = new ArrayList<>();
        for (String c : ctx) {
            if (!c.contains(".conv.") && !c.contains(".val.")) {
                out.add(c);
            }
        }
        return out;
    }

    private static List<String> buildPrints(String f, String target, List<String> ctx, String chName,
                                            String srcName, String eo, String ao, String result,
                                            String note, String targetName) {
        return List.of(
                "[INFO] 比较字段 " + f + "（报告渠道 " + chName + " / " + srcName + "）",
                "[INFO] " + targetName + "=" + target + "，命中Ctx=" + String.join(",", ctx),
                "[INFO] EO=" + eo + "，AO=" + ao + " → " + result
                        + (note == null || note.isEmpty() ? "" : "（" + note + "）"));
    }

    /**
     * Field-scoped log lines ({@code scope == "field"}) derived from {@link #buildPrints}: every line
     * carries {@code field} (the field id) plus {@code channelId} / {@code sourceId} so the viewer can locate
     * and highlight it in the full-log tab. The channel / source **names are not written** (the viewer resolves
     * them from the ids at load time). These lines live **only** in {@code item.logs}: the field
     * entries themselves carry no logs (see {@code docs/DATA_SCHEMA.md} §3).
     */
    private static List<ItemLog> buildFieldLogs(String f, String fieldId, int chId, int srcId,
                                                String target, List<String> ctx,
                                                String chName, String srcName, String eo, String ao,
                                                String result, String note, String targetName,
                                                int sn, int idx) {
        String stamp = "2024-08-14 10:24:" + pad2(sn * 10 + (idx % 10)) + ".";
        String prefix = "[" + chName + "/" + srcName + "] ";
        List<ItemLog> out = new ArrayList<>();
        int i = 0;
        for (String text : buildPrints(f, target, ctx, chName, srcName, eo, ao, result, note, targetName)) {
            out.add(ItemLog.builder()
                    .scope("field")
                    .channelId(chId)
                    .sourceId(srcId)
                    .field(fieldId)
                    .text(stamp + (100 + i * 40) + " INFO  " + prefix + text.replaceFirst("^\\[INFO\\]\\s*", ""))
                    .build());
            i++;
        }
        return out;
    }

    private static String genValue(String kind, Random rng) {
        return switch (kind) {
            case "id" -> "TX-2024-" + (100000 + rng.nextInt(900000));
            case "num" -> String.format("%.2f", 100000 + rng.nextDouble() * 9900000);
            case "date" -> LocalDate.of(2024, 1, 1).plusDays(rng.nextInt(364)).toString();
            case "code" -> List.of("USD", "CNY", "HKD", "JPY", "EUR").get(rng.nextInt(5));
            case "product" -> List.of("IRS", "OIS", "BSW", "CDS", "FXS", "FXF").get(rng.nextInt(6));
            case "text" -> {
                double roll = rng.nextDouble();
                if (roll < 0.08) {
                    yield "";
                }
                if (roll < 0.16) {
                    yield "   ";
                }
                if (roll < 0.24) {
                    yield "ABC\u200BBank";
                }
                yield List.of("ABC Bank", "Citi Group", "HSBC", "Nomura", "Goldman Sachs").get(rng.nextInt(5));
            }
            case "multi" -> MULTI_TEXT;
            default -> "VAL-" + rng.nextInt(9999);
        };
    }

    private static String mutateValue(String v, String kind, Random rng) {
        return switch (kind) {
            case "num" -> {
                double n = Double.parseDouble(v);
                double delta = (rng.nextBoolean() ? -1 : 1) * (0.01 + rng.nextInt(99));
                yield String.format("%.2f", n + delta);
            }
            case "date" -> LocalDate.parse(v).plusDays(1 + rng.nextInt(9)).toString();
            case "code" -> {
                List<String> codes = Arrays.asList("USD", "CNY", "HKD", "JPY", "EUR");
                yield codes.stream().filter(c -> !c.equals(v)).findFirst().orElse("GBP");
            }
            case "product" -> {
                List<String> ps = Arrays.asList("IRS", "OIS", "BSW", "CDS", "FXS", "FXF");
                yield ps.stream().filter(x -> !x.equals(v)).findFirst().orElse("OPTION");
            }
            case "id" -> v.substring(0, v.length() - 1) + rng.nextInt(10);
            case "multi" -> v.replace("已确认条款", "存在差异条款") + "\n[差异] 新增差异行：内容不一致。";
            case "text" -> {
                List<String> texts = List.of("XYZ Bank", "Deutsche Bank", "Mizuho", "BNP Paribas", "Barclays");
                yield texts.stream().filter(x -> !x.equals(v)).findFirst().orElse("Other Bank");
            }
            default -> "VAL-" + rng.nextInt(9999);
        };
    }

    private static String noteFor(String kind) {
        return switch (kind) {
            case "num" -> "数值差异";
            case "date" -> "日期差异";
            case "code", "product" -> "码值差异";
            case "multi" -> "内容差异";
            default -> "值不一致";
        };
    }

    private static String genUnconverted(String eo, String k) {
        return switch (k) {
            case "num" -> String.valueOf(Math.round(Double.parseDouble(eo) * 100));
            case "date" -> eo.replace("-", "");
            case "code", "product" -> eo.toLowerCase();
            case "text" -> "  " + eo + "  ";
            case "id" -> eo.replace("TX-", "");
            default -> eo;
        };
    }

    private static double convProb(String k) {
        return switch (k) {
            case "num" -> 0.6;
            case "date", "code" -> 0.5;
            case "text" -> 0.45;
            case "product" -> 0.3;
            case "id" -> 0.2;
            case "multi" -> 0.15;
            default -> 0.3;
        };
    }

    private static String convRuleFor(String k, Random rng) {
        return switch (k) {
            case "num" -> rng.nextBoolean() ? "@round2" : "@scale100";
            case "date" -> "@dateFormat(YYYY-MM-DD)";
            case "code", "product" -> "@toUpper";
            case "text" -> rng.nextBoolean() ? "@trim" : "@normalizeSpace";
            case "id" -> "@normalizeId";
            case "multi" -> "@trimLines";
            default -> "@normalize";
        };
    }

    private static String valRuleFor(String k, Random rng) {
        return switch (k) {
            case "code" -> "enum: ['USD', 'CNY', 'HKD', 'JPY', 'EUR']";
            case "num" -> "regex:^\\d+(\\.\\d{2})?$";
            case "date" -> "regex:^\\d{4}-\\d{2}-\\d{2}$";
            case "id" -> "regex:^TX-\\d{6}$";
            case "product" -> "enum: ['IRS', 'OIS', 'BSW', 'CDS', 'FXS', 'FXF']";
            case "text" -> rng.nextBoolean() ? "@length<=64" : "@notNull";
            case "multi" -> "@maxLines<=3";
            default -> "@notNull";
        };
    }

    private static String genExcelMapping(String target, List<String> ctx, boolean sample) {
        List<String> keys = ctx != null && !ctx.isEmpty() ? ctx : List.of("ctx.default");
        if (!sample) {
            return "-; " + target;
        }
        StringBuilder sb = new StringBuilder();
        for (String ck : keys) {
            if (sb.length() > 0) {
                sb.append('\n');
            }
            sb.append(ck).append(":\n-; ").append(target).append("\n- boolean(").append(target).append(") = False");
        }
        return sb.toString();
    }

    private static String genExcelRuleText(String rule, List<String> ctx, boolean sample) {
        if (rule == null) {
            return "（未配置）";
        }
        List<String> keys = ctx != null && !ctx.isEmpty() ? ctx : List.of("ctx.default");
        if (!sample) {
            return "-; " + rule;
        }
        StringBuilder sb = new StringBuilder();
        for (String ck : keys) {
            if (sb.length() > 0) {
                sb.append('\n');
            }
            sb.append(ck).append(":\n-; ").append(rule).append("\n- @fallback");
        }
        return sb.toString();
    }

    private static String pad2(int n) {
        return String.format("%02d", n);
    }

    private static FileEntry fileEntry(String name, String dir) {
        return FileEntry.builder().name(name).path("data/" + dir + "/" + name).build();
    }

    private static String fileEntryName(FileEntry fe) {
        return fe != null && fe.getName() != null ? fe.getName() : "";
    }

    private static String joinNames(List<FileEntry> entries) {
        List<String> names = new ArrayList<>();
        for (FileEntry fe : entries) {
            names.add(fileEntryName(fe));
        }
        return String.join(", ", names);
    }

    /* ------------------------------------------------------------------ */
    /*  Multi-file mode                                                   */
    /* ------------------------------------------------------------------ */

    /**
     * Computes the precomputed summary for one item (manifest metadata).
     *
     * <p>Single source of truth for the counters: only <b>enabled</b> channels
     * ({@code channels[].enabled}, absent means enabled) contribute fields, and messages /
     * logs are scoped the same way (item-scoped entries always count, channel-scoped ones
     * only when their channel is enabled). This mirrors {@code itemStatsPure} in
     * {@code public/core.js}, so the sidebar card can never disagree with the field table.</p>
     */
    public static ItemSummary itemStats(ValidationItem item) {
        Set<Integer> enabledIds = new HashSet<>();
        for (Channel ch : item.getChannels()) {
            if (ch.getEnabled() == null || ch.getEnabled()) {
                enabledIds.add(ch.getId());
            }
        }
        int total = 0, passed = 0, failed = 0;
        for (Channel ch : item.getChannels()) {
            if (ch.getEnabled() != null && !ch.getEnabled()) {
                continue;
            }
            for (Source s : ch.getSources()) {
                for (Field f : s.getFields()) {
                    total++;
                    if ("PASSED".equals(f.getResult())) {
                        passed++;
                    } else {
                        failed++;
                    }
                }
            }
        }
        int warnings = 0, errors = 0, uncompared = 0, logs = 0;
        if (item.getErrors() != null) {
            for (Message m : item.getErrors()) {
                if (refInScope(null, m.getChannel(), enabledIds)) {
                    errors++;
                }
            }
        }
        if (item.getWarnings() != null) {
            for (Message m : item.getWarnings()) {
                if (refInScope(null, m.getChannel(), enabledIds)) {
                    warnings++;
                }
            }
        }
        if (item.getUncompared() != null) {
            for (UncomparedEntry u : item.getUncompared()) {
                if (refInScope(null, u.getChannel(), enabledIds)) {
                    uncompared++;
                }
            }
        }
        if (item.getLogs() != null) {
            for (ItemLog l : item.getLogs()) {
                if (refInScope(l.getChannelId(), null, enabledIds)) {
                    logs++;
                }
            }
        }
        return ItemSummary.builder()
                .total(total)
                .passed(passed)
                .failed(failed)
                .rate(total == 0 ? 0 : Math.round(passed * 100f / total))
                .warnings(warnings)
                .warningsIgnored(0)
                .errors(errors)
                .uncompared(uncompared)
                .logs(logs)
                .build();
    }

    /** Scope test for an item-level entry: item-scoped (no channel) always counts. */
    private static boolean refInScope(Integer channelId, String channelName, Set<Integer> enabledIds) {
        Integer id = channelId != null ? channelId : (channelName == null ? null : CHANNEL_IDS.get(channelName));
        return id == null || enabledIds.contains(id);
    }

    /**
     * Splits the dataset into multi-file mode: writes the manifest
     * ({@code report-validation-data.json}, {@code mode: "multi"}) and one file per item
     * under {@code data/items/&lt;tradeId&gt;.json}. Returns the manifest items.
     */
    public static List<ManifestItem> splitToFiles(ValidationDataset dataset, Path outDir) throws IOException {
        return splitToFiles(dataset, outDir, "report-validation-data.json");
    }

    /**
     * Same as {@link #splitToFiles(ValidationDataset, Path)} but writes the manifest under
     * {@code manifestName} (batches use the default name; the hook exists for callers that need
     * a differently named manifest in the same directory).
     *
     * <p>The manifest keeps the dataset's top-level fields ({@code mode} / {@code reportEnv} /
     * {@code creationType} / the three declaration tables / {@code skippedItems}) so multi-file mode is a
     * drop-in equivalent of single-file mode for the viewer (see {@code docs/DATA_SCHEMA.md} §2).</p>
     */
    public static List<ManifestItem> splitToFiles(ValidationDataset dataset, Path outDir, String manifestName) throws IOException {
        List<ManifestItem> manifestItems = new ArrayList<>();
        for (ValidationItem it : dataset.getItems()) {
            String file = "data/items/" + it.getTradeId() + ".json";
            writeJson(outDir.resolve(file), it);
            manifestItems.add(ManifestItem.builder()
                    .tradeId(it.getTradeId())
                    .reportDate(it.getReportDate())
                    .generatedAt(it.getGeneratedAt())
                    .platform(it.getPlatform())
                    .product(it.getProduct())
                    .productCategory(it.getProductCategory())
                    .counterpartyItemId(it.getCounterpartyItemId())
                    .platformOriTradeId(it.getPlatformOriTradeId())
                    .platformOriTradeDealId(it.getPlatformOriTradeDealId())
                    .file(file)
                    .summary(itemStats(it))
                    .build());
        }
        Map<String, Object> manifest = new LinkedHashMap<>();
        manifest.put("mode", "multi");
        manifest.put("reportEnv", dataset.getReportEnv());
        // 顶层字段必须与单文件模式一致（DATA_SCHEMA.md §2）：缺 creationType 会让查看器
        // 把真实用户数据误判为示例数据（Sample 徽标 / 示例数据提示），缺 skippedItems 会丢失「已跳过 item」，
        // 缺三张声明表则 item 文件里的 id 引用无从解析。
        // 键顺序固定为 `…声明表 → usedCtxKeyDefs → skippedItems → items`（与单文件模式一致）。
        manifest.put("creationType", dataset.getCreationType());
        manifest.put("reportChannelDefs", dataset.getReportChannelDefs());
        manifest.put("sourceChannelDefs", dataset.getSourceChannelDefs());
        manifest.put("usedCtxKeyDefs", dataset.getUsedCtxKeyDefs());
        manifest.put("skippedItems", dataset.getSkippedItems());
        manifest.put("items", manifestItems);
        writeJson(outDir.resolve(manifestName), manifest);
        return manifestItems;
    }

    /* ------------------------------------------------------------------ */
    /*  Config / ignore / batch                                           */
    /* ------------------------------------------------------------------ */

    public static ValidationConfig generateConfig() {
        return ValidationConfig.builder()
                .runType("dev")
                .urls(ValidationConfig.Urls.builder()
                        .data("report-validation-data.json")
                        .defaultDataMode("default")
                        .help("batch-help.json")
                        .ignore("ignore-config-by-platform.json")
                        .batches("batches-index.json")
                        .scan("/scan")
                        .build())
                .ui(ValidationConfig.Ui.builder()
                        .lang("zh-CN").theme("light").sidebarMode("combined")
                        .sidebarWidth(280).reportCatDefault(null)
                        .batchDockSide("left").progressBarStyle("status")
                        .build())
                .features(ValidationConfig.Features.builder()
                        .uncomparedXpath(true).uncomparedItems(true).uncomparedCsv(true)
                        .logs(true).conversionRule(true).validationRule(true)
                        .excelMapping(true).sourceFilter(true).modalRules(true)
                        .columnHover(true).sidebarSearch(true).sidebarTradeId(true)
                        .compare(true).healthOverview(true).globalSearch(true)
                        .keyboardShortcuts(true).modalPrints(true).recentBatches(true).batchHelp(true)
                        .revealPath(true)
                        .descriptionEx(true)
                        .clearLocalCache(true)
                        .homeButton(true)
                        .build())
                .healthOptions(ValidationConfig.HealthOptions.builder()
                        .mode("fields")
                        .cards(true)
                        .charts(ValidationConfig.Charts.builder()
                                .overall(true).channel(true).failDist(true)
                                .productCat(true).product(true).platform(true)
                                .build())
                        .dist(true)
                        .items(true)
                        .itemsPlatform(true)
                        .filters(ValidationConfig.Filters.builder()
                                .date(true).channel(true).platform(true)
                                .category(false).product(false)
                                .build())
                        .build())
                .limits(ValidationConfig.Limits.builder()
                        .pageSize(20).pageSizeOptions(List.of(10, 20, 50))
                        .sidebarPageSize(8).msgPageSize(20).globalSearchLimit(200)
                        .descExPageSize(5)
                        .ignoreMgrPageSize(10)
                        .build())
                .batches(ValidationConfig.BatchesConfig.builder()
                        .recentCount(5).pageSize(8).listMode("lazy")
                        .detailMode("quick").panelWidth(320)
                        .build())
                .columns(ValidationConfig.ColumnsConfig.builder()
                        .defaults(orderedColumns())
                        .build())
                .build();
    }

    /**
     * 忽略配置默认值：空配置（不忽略任何条目）。
     * 运行期由查看器的 {@code POST /api/ignore} 回写到当前生效的配置文件。
     */
    public static Map<String, PlatformIgnore> generateIgnoreConfig() {
        return new LinkedHashMap<>();
    }

    public static BatchMeta generateBatchMeta(ValidationDataset dataset, String dataUrl, String dataMode) {
        Map<String, Object> summary = new LinkedHashMap<>();
        summary.put("items", dataset.getItems().size());
        summary.put("channels", CHANNEL_NAMES.length);
        return BatchMeta.builder()
                .batchId("batch-20260816-0400")
                .batchName("nightly-20260816")
                .date("2026-08-16")
                .executedAt("2026-08-16T04:00:00+08:00")
                .formatVersion(API_VERSION)
                .cwd(System.getProperty("user.dir"))
                .commandLine(List.of("java", "-jar", "ccp-report.jar", "--job=nightly",
                        "--date=2026-08-16", "--channels=HKTR,JSFA,CFTC"))
                .argv(List.of("--job=nightly", "--date=2026-08-16", "--channels=HKTR,JSFA,CFTC"))
                .summary(summary)
                .description("夜间全量批处理：\n- 渠道：HKTR / JSFA / CFTC\n- 范围：当日全部交易\n- 模式：全量比对 + 汇总报表")
                // 任务说明扩展内容（只读）：Markdown 表格示例（查看器渲染为带搜索/排序/分页的表格）。
                .descriptionEx(DescriptionEx.builder()
                        .contentType("markDownTable")
                        .plainContent(descExSampleTable())
                        .build())
                .reportEnv("OTCXXX")
                .creationType("sample")
                .dataUrl(dataUrl)
                .dataMode(dataMode)
                // 批次级忽略配置：与索引条目保持同一份地址（查看器按索引的 ignoreUrl 加载/回写）。
                .ignoreUrl("ignore-config-by-platform.json")
                .build();
    }

    /**
     * descriptionEx 的 Markdown 表格示例（3 列；渲染层统一左对齐）：覆盖 {@code \|} 转义、
     * 空单元格、最小内联格式（{@code `code`} / {@code **bold**}）与超过工具阈值的行数
     * （18 行 / 每页 5 行 = 4 页 &gt; 3，故表头排序筛选与页码控件均会展示）。
     */
    private static String descExSampleTable() {
        return """
                | 序号 | 检查项 | 说明 |
                | --- | --- | --- |
                | 1 | 数据接入完整性 | 覆盖 `HKTR` / `JSFA` / `CFTC` |
                | 2 | 字段映射校验 | 含 **EO/AO** 双侧比对 |
                | 3 | 上下文命中率 | 命中率 92% |
                | 4 | 转换规则回归 | 含转义演示：a \\| b |
                | 5 | 未比较项核对 | 与上一批次对齐 |
                | 6 | 已知差异确认 | 见任务说明 |
                | 7 | 报表汇总 |  |
                | 8 | 监管报表抽取 | 全量 |
                | 9 | 渠道口径复核 | 仅 HKTR |
                | 10 | 边界值校验 | 多行文本演示 |
                | 11 | 金额精度校验 | 保留 2 位小数 |
                | 12 | 结果归档 | 归档至 `generated/` |
                | 13 | 报表口径复核 | 与 HKTR 口径一致 |
                | 14 | 汇总校验 | 含 **汇总** 双跑 |
                | 15 | 抽样复核 | 抽样 10% |
                | 16 | 异常清单确认 | 见 `notes/` 附件 |
                | 17 | 上线前检查 | 发布窗口 22:00 |
                | 18 | 归档与签名 | SHA256 校验 |
                """;
    }

    public static BatchIndex generateBatchIndex(BatchMeta meta, String dataUrl, String ignoreUrl,
                                                String basedir, String path) {
        // 索引不写 cwd / dataMode（前端从不读取；如需可从 batch-meta.json 读）——与 lib/scanner.js 保持一致。
        BatchEntry entry = BatchEntry.builder()
                .batchId(meta.getBatchId())
                .batchName(meta.getBatchName())
                .date(meta.getDate())
                .executedAt(meta.getExecutedAt())
                .formatVersion(meta.getFormatVersion())
                .dataUrl(dataUrl)
                .ignoreUrl(ignoreUrl)
                .path(path)
                .commandLine(meta.getCommandLine())
                .argv(meta.getArgv())
                .description(meta.getDescription())
                .summary(meta.getSummary())
                .reportEnv(meta.getReportEnv())
                .build();
        return BatchIndex.builder()
                .schemaVersion(1)
                .generatedAt(java.time.Instant.now().toString())
                .basedir(basedir)
                .count(1)
                .batches(List.of(entry))
                .build();
    }

    /* ------------------------------------------------------------------ */
    /*  Output                                                            */
    /* ------------------------------------------------------------------ */

    public static void writeAll(Path outDir) throws IOException {
        writeAll(outDir, DataMode.single);
    }

    /** Writes the full viewer data set into {@code outDir} using the given data mode. */
    public static void writeAll(Path outDir, DataMode mode) throws IOException {
        ValidationDataset dataset = generateDataset();
        ValidationConfig config = generateConfig();
        Map<String, PlatformIgnore> ignore = generateIgnoreConfig();

        String dataMode = mode.name();
        Path batchDir = outDir.resolve("batches").resolve("2026-08-16").resolve("batch-20260816-0400");
        String batchDataUrl = "batches/2026-08-16/batch-20260816-0400/report-validation-data.json";
        String ignoreUrl = "ignore-config-by-platform.json";

        BatchMeta meta = generateBatchMeta(dataset, "report-validation-data.json", dataMode);
        BatchIndex index = generateBatchIndex(meta, batchDataUrl, ignoreUrl,
                toWeb(outDir.resolve("batches").toAbsolutePath()),
                toWeb(batchDir.toAbsolutePath()));

        Files.createDirectories(batchDir);

        if (mode == DataMode.multi) {
            // 多文件模式：主数据与批次数据都是清单（默认模板数据即主数据，不再另写一份）。
            splitToFiles(dataset, outDir);
            splitToFiles(dataset, batchDir);
        } else {
            writeJson(outDir.resolve("report-validation-data.json"), dataset);
            writeJson(batchDir.resolve("report-validation-data.json"), dataset);
        }

        writeJson(outDir.resolve("config.json"), config);
        writeJson(outDir.resolve("ignore-config-by-platform.json"), ignore);
        writeJson(outDir.resolve("batches-index.json"), index);
        writeJson(batchDir.resolve("batch-meta.json"), meta);
    }

    private static void writeJson(Path file, Object value) throws IOException {
        Files.createDirectories(file.getParent());
        Files.writeString(file, MAPPER.writeValueAsString(value), StandardCharsets.UTF_8);
    }

    private static String toWeb(Path p) {
        return p.toString().replace('\\', '/');
    }

    private static Map<String, Boolean> orderedColumns() {
        // 必须与查看器 public/app.js 的 DEFAULT_COLUMNS 及 public/config.schema.json 中公布的列名与**顺序**一致，
        // 否则生成的 config.json 里 columns.default 会被查看器静默忽略（未知列名）或顺序与界面不符。
        // 顺序：报告渠道 → 来源渠道 → 报告字段 → 用户标签 → 类型 → 命中Ctx
        //       → 表达式系列（CMP-L / CMP-R / CVT-L / CVT-R / VDT）
        //       → 期望值系列（EO-U / EO / AO-U / AO）→ 结果 → 说明
        Map<String, Boolean> m = new LinkedHashMap<>();
        m.put("channel", true);
        m.put("source", true);
        m.put("field", true);
        m.put("userTag", true);
        m.put("type", false);
        m.put("ctxs", false);
        m.put("eoEl", false);
        m.put("aoEl", false);
        m.put("eoCvtEl", false);
        m.put("aoCvtEl", false);
        m.put("vdtEl", false);
        m.put("eoUnconverted", false);
        m.put("eo", true);
        m.put("aoUnconverted", false);
        m.put("ao", true);
        m.put("result", true);
        m.put("remarks", false);
        return m;
    }

    public static void main(String[] args) throws IOException {
        Path out = Path.of("generated");
        DataMode mode = DataMode.single;
        for (String arg : args) {
            if ("--split".equals(arg) || "--multi".equals(arg)) {
                mode = DataMode.multi;
            } else if ("--single".equals(arg)) {
                mode = DataMode.single;
            } else if (arg.startsWith("--mode=")) {
                mode = DataMode.parse(arg.substring("--mode=".length()));
            } else if (!arg.startsWith("-")) {
                out = Path.of(arg);
            }
        }
        writeAll(out, mode);
        System.out.println("Generated validation JSON files (" + mode + ") -> " + out.toAbsolutePath());
    }
}
