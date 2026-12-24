// EPUBCheck over many files in one process: starting Java for each takes far
// longer than checking. Reads paths from stdin; writes one line per file, in
// any order: path, a tab, and the first problem ('' when the file is valid).
//   java -cp epubcheck.jar scripts/EpubCheckBatch.java < paths.txt
import com.adobe.epubcheck.api.EPUBLocation;
import com.adobe.epubcheck.api.EpubCheck;
import com.adobe.epubcheck.api.MasterReport;
import com.adobe.epubcheck.messages.Message;
import com.adobe.epubcheck.messages.Severity;
import com.adobe.epubcheck.util.FeatureEnum;
import java.io.*;
import java.nio.charset.StandardCharsets;
import java.util.List;
import java.util.concurrent.*;

public class EpubCheckBatch {
  static class FirstProblem extends MasterReport {
    volatile String text = "";

    @Override
    public void message(Message message, EPUBLocation location, Object... args) {
      Severity severity = message.getSeverity();
      boolean problem = severity == Severity.FATAL || severity == Severity.ERROR || severity == Severity.WARNING;
      if (problem && text.isEmpty()) {
        text = message.getID() + " " + message.getMessage(args) + (location == null ? "" : " @" + location.getPath());
      }
    }

    @Override
    public void info(String resource, FeatureEnum feature, String value) {}

    @Override
    public int generate() {
      return 0;
    }

    @Override
    public void initialize() {}
  }

  public static void main(String[] args) throws Exception {
    List<String> paths = new BufferedReader(new InputStreamReader(System.in, StandardCharsets.UTF_8)).lines().toList();
    PrintStream out = new PrintStream(new FileOutputStream(FileDescriptor.out), true, "UTF-8");
    PrintStream quiet = new PrintStream(OutputStream.nullOutputStream());
    System.setOut(quiet); // EPUBCheck prints its own report
    System.setErr(quiet);
    int threads = Math.max(1, Runtime.getRuntime().availableProcessors() / 2);
    ExecutorService pool = Executors.newFixedThreadPool(threads);
    for (String path : paths) {
      pool.submit(() -> {
        FirstProblem report = new FirstProblem();
        try {
          new EpubCheck(new File(path), report).check();
        } catch (Throwable error) {
          report.text = "crashed: " + error;
        }
        out.println(path + "\t" + report.text.replaceAll("\\s+", " "));
      });
    }
    pool.shutdown();
    if (!pool.awaitTermination(1, TimeUnit.HOURS)) System.exit(1);
  }
}
