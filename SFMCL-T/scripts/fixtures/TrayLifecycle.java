import java.nio.file.Files;
import java.nio.file.Path;

/** A local process fixture, not Minecraft. Exercises the launcher's real JVM lifecycle. */
public final class TrayLifecycle {
    public static void main(String[] args) throws Exception {
        Path marker = Path.of(args[0]);
        Path stop = Path.of(args[1]);
        Files.writeString(marker, Long.toString(ProcessHandle.current().pid()));
        System.out.println("TRAY_LIFECYCLE_READY");
        while (!Files.exists(stop)) Thread.sleep(100);
        System.out.println("TRAY_LIFECYCLE_EXIT");
    }
}
