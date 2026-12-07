import java.io.BufferedReader;
import java.io.InputStreamReader;
import java.nio.channels.FileChannel;
import java.nio.channels.FileLock;
import java.nio.file.Path;
import java.nio.file.StandardOpenOption;

class WorldLock {
    public static void main(String[] args) throws Exception {
        try (FileChannel file = FileChannel.open(Path.of(args[0]),
                StandardOpenOption.CREATE, StandardOpenOption.WRITE);
             BufferedReader commands = new BufferedReader(new InputStreamReader(System.in))) {
            FileLock lock = null;
            String command;
            while ((command = commands.readLine()) != null) {
                switch (command) {
                    case "try":
                        lock = file.tryLock();
                        System.out.println(lock == null ? "busy" : "acquired");
                        break;
                    case "release":
                        lock.release();
                        lock = null;
                        System.out.println("released");
                        break;
                    default:
                        throw new IllegalArgumentException(command);
                }
            }
        }
    }
}
