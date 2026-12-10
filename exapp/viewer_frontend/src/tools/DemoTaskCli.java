import java.io.FileDescriptor;
import java.io.FileOutputStream;
import java.io.PrintStream;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.List;

/**
 * 演示用的「验证任务 CLI」—— Java 单文件版（JDK 11+ 可直接 `java DemoTaskCli.java ...` 运行）。
 *
 * 存在的意义：`task-config.json` 的 `cli.command` 默认指向本文件，让 New Validation 向导
 * 开箱就能跑通（含 ANSI 彩色输出、`\r` 行内进度、失败退出码），并顺带给出**真实 Java CLI 的
 * 参数名约定**：
 *
 * <pre>
 *   java DemoTaskCli.java &lt;子命令&gt; [--date YYYY-MM-DD] [--env A|B|C] [--projects a,b,c] [--subprojects a,b] [--projects-file path] [--platforms a,b] [--ignore-file path]
 *                           [--task-name "..." --task-desc "..." --tags x,y]
 *                           [--force] [--no-cache] [--log-level X] [--keep-reports]
 *                           [--simulate-fail] [--exit-code N]
 * </pre>
 *
 * 参数两种写法都认：`--date 2026-12-10`（两步）与 `--date=2026-12-10`（一步）——
 * 向导默认用后者（`task-config.json` 的 `steps.*.joining` 默认 `"="`）。
 *
 * 接真实 CLI（例如 `java -jar validation-cli.jar`）时把 `cli.command` 改掉即可，本文件可以删。
 *
 * 注意：输出统一走 UTF-8 字节流 —— Windows 控制台默认代码页是 GBK，
 * 用 System.out 直接打印中文会被按 GBK 编码，查看器按 UTF-8 解码就成了乱码。
 */
public final class DemoTaskCli {

    private static PrintStream out;
    private static PrintStream err;

    // ANSI 颜色
    private static final String R = "\u001b[0m";
    private static final String BOLD = "\u001b[1m";
    private static final String DIM = "\u001b[2m";
    private static final String RED = "\u001b[31m";
    private static final String GREEN = "\u001b[32m";
    private static final String YELLOW = "\u001b[33m";
    private static final String BLUE = "\u001b[34m";
    private static final String MAGENTA = "\u001b[35m";
    private static final String CYAN = "\u001b[36m";

    public static void main(String[] args) throws Exception {
        out = new PrintStream(new FileOutputStream(FileDescriptor.out), true, StandardCharsets.UTF_8);
        err = new PrintStream(new FileOutputStream(FileDescriptor.err), true, StandardCharsets.UTF_8);

        List<String> argv = new ArrayList<>();
        for (String a : args) argv.add(a);

        long started = System.currentTimeMillis();
        String sub = argv.isEmpty() ? "(none)" : argv.get(0);

        out.println(BOLD + CYAN + "== DemoTaskCli " + R + DIM + "(演示用，不是真实验证器)" + R);
        out.println(BLUE + "子命令" + R + "  : " + sub);
        out.println(BLUE + "报告日期" + R + ": " + val(argv, "--date", "(未指定)"));
        out.println(BLUE + "环境" + R + "    : " + val(argv, "--env", "(未指定)"));

        String projects = val(argv, "--projects", "");
        List<String> ids = new ArrayList<>();
        if (projects != null) {
            for (String s : projects.split(",")) {
                if (!s.trim().isEmpty()) ids.add(s.trim());
            }
        }
        out.println(BLUE + "验证项目" + R + ": " + (ids.isEmpty() ? "(无)" : String.join(", ", ids)));
        String subs = val(argv, "--subprojects", "");
        if (subs != null && !subs.isEmpty()) out.println(BLUE + "子项目" + R + "  : " + subs);
        String projFile = val(argv, "--projects-file", "");
        if (projFile != null && !projFile.isEmpty()) out.println(BLUE + "项目文件" + R + ": " + projFile);
        if (has(argv, "--task-name")) out.println(BLUE + "任务名称" + R + ": " + val(argv, "--task-name", ""));
        if (has(argv, "--tags")) out.println(BLUE + "任务标签" + R + ": " + val(argv, "--tags", ""));

        List<String> extra = new ArrayList<>();
        for (String f : new String[] { "--force", "--no-cache", "--keep-reports", "--strict" }) {
            if (has(argv, f)) extra.add(f);
        }
        if (has(argv, "--log-level")) extra.add("--log-level " + val(argv, "--log-level", ""));
        String platforms = val(argv, "--platforms", "");
        if (platforms != null && !platforms.isEmpty()) extra.add("--platforms " + platforms);
        String ignoreFile = val(argv, "--ignore-file", "");
        if (ignoreFile != null && !ignoreFile.isEmpty()) extra.add("--ignore-file " + ignoreFile);
        String since = val(argv, "--since", "");
        if (since != null && !since.isEmpty()) extra.add("--since " + since);
        String note = val(argv, "--note", "");
        if (note != null && !note.isEmpty()) extra.add("--note " + note);
        String scopes = val(argv, "--scopes", "");
        if (scopes != null && !scopes.isEmpty()) extra.add("--scopes " + scopes);
        out.println(BLUE + "附加参数" + R + ": " + (extra.isEmpty() ? "(无)" : String.join(", ", extra)));
        out.println();

        if (has(argv, "--simulate-fail")) {
            err.println(RED + "ERROR" + R + " 模拟失败：报表文件缺失（demo --simulate-fail）");
            Thread.sleep(120);
            System.exit(intVal(argv, "--exit-code", 1));
        }

        // 模拟逐个项目的处理过程：短进度行用 \r 覆盖，验证前端「行内刷新」而不是刷屏
        out.println(DIM + "--- 开始处理 ---" + R);
        for (int i = 0; i < 3; i += 1) {
            out.print("\r" + YELLOW + "准备中 " + repeat("▇", i + 1) + repeat("▁", 2 - i) + " " + ((i + 1) * 33) + "%" + R);
            out.flush();
            Thread.sleep(150);
        }
        out.print("\r" + repeat(" ", 28) + "\r");
        out.flush();

        List<String> targets = ids.isEmpty() ? List.of("(no-project)") : ids;
        for (String id : targets) {
            out.println(GREEN + "✓" + R + " " + id + " " + DIM + "校验通过" + R + " " + MAGENTA + "[" + ids.size() + " 项]" + R);
            Thread.sleep(60);
        }

        out.println();
        if (ids.size() > 3) out.println(YELLOW + "WARN" + R + " 仅演示，实际只处理了 " + ids.size() + " 个项目");
        String took = String.format(java.util.Locale.ROOT, "%.2f", (System.currentTimeMillis() - started) / 1000.0);
        out.println(BOLD + GREEN + "完成" + R + "：共 " + ids.size() + " 个项目，用时 " + took + "s");
        out.flush();
        System.exit(intVal(argv, "--exit-code", 0));
    }

    /** 取 `--flag value` 或 `--flag=value` 的值（缺省返回 dflt）。 */
    private static String val(List<String> argv, String flag, String dflt) {
        for (int i = 0; i < argv.size(); i += 1) {
            String a = argv.get(i);
            if (a.equals(flag)) return i + 1 < argv.size() ? argv.get(i + 1) : dflt;
            if (a.startsWith(flag + "=")) return a.substring(flag.length() + 1);
        }
        return dflt;
    }

    /** 该 flag 是否出现（`--flag` 与 `--flag=value` 都算）。 */
    private static boolean has(List<String> argv, String flag) {
        for (String a : argv) {
            if (a.equals(flag) || a.startsWith(flag + "=")) return true;
        }
        return false;
    }

    private static int intVal(List<String> argv, String flag, int dflt) {
        try {
            return Integer.parseInt(val(argv, flag, String.valueOf(dflt)));
        } catch (NumberFormatException e) {
            return dflt;
        }
    }

    private static String repeat(String s, int n) {
        StringBuilder sb = new StringBuilder();
        for (int i = 0; i < Math.max(0, n); i += 1) sb.append(s);
        return sb.toString();
    }
}
