import java.io.*;
import java.util.*;
import java.util.concurrent.*;
import java.util.concurrent.atomic.*;
import java.net.URI;
import javax.xml.datatype.DatatypeFactory;

// Source for the Java preview compatibility matrix. All data is synthetic.
// Run this source directly with each supported JDK. No application classes required.
public class JavaPreviewCases {
  static class Opaque implements Serializable {
    private static final long serialVersionUID = 1L;
    private void writeObject(ObjectOutputStream stream) throws IOException {
      stream.writeUTF("opaque-payload-x");
      stream.write(new byte[390]); // block data longer than 255 bytes
    }
  }
  static class Ambiguous implements Serializable {
    private static final long serialVersionUID = 1L;
    String label = "notWritten";
    private void writeObject(ObjectOutputStream stream) throws IOException {
      stream.writeUTF("private-format");
    }
  }
  record Review(String status, String email, String token, Object attachment,
                java.sql.Timestamp updated, List<String> reviewers, String note) implements Serializable {}

  enum Status { APPROVED, PENDING }
  record Details(String label, Object extra) implements Serializable {}
  static class ReviewList extends ArrayList<String> {
    private static final long serialVersionUID = 1L;
    final String reviewer = "Reviewer";
    ReviewList() { super(List.of("a", "b")); }
  }
  static void emit(String name,Object o) throws IOException {
    var b = new ByteArrayOutputStream();
    try (var s = new ObjectOutputStream(b)) {
      s.writeObject(o);
    }
    System.out.println(name+"\t"+o.getClass().getName()+"\t"+Base64.getEncoder().encodeToString(b.toByteArray()));
  }
  public static void main(String[] args) throws Exception {
    System.out.println("jdk=" + Runtime.version().feature());
    TimeZone.setDefault(TimeZone.getTimeZone("UTC"));
    var ts = java.sql.Timestamp.valueOf("2026-03-04 12:34:56.123456789");
    var calendar = new GregorianCalendar(TimeZone.getTimeZone("Europe/Amsterdam"));
    calendar.setTimeInMillis(1772627696000L);
    var list = new ArrayList<>(List.of("a","b"));
    var map = new HashMap<>(Map.of("file","item"));
    emit("timestamp", ts);
    emit("sqlDate", java.sql.Date.valueOf("2026-03-04"));
    emit("sqlTime", java.sql.Time.valueOf("12:34:56"));
    emit("calendar", calendar);
    emit("xmlDate", DatatypeFactory.newInstance().newXMLGregorianCalendar("2026-03-04T12:34:56.123+01:00"));
    emit("currency", Currency.getInstance("EUR"));
    emit("locale", Locale.forLanguageTag("nl-NL"));
    emit("uri", URI.create("https://example.test/receipt"));
    emit("builder",new StringBuilder("hello"));
    if (Serializable.class.isAssignableFrom(Optional.class)) throw new AssertionError("Unexpected Optional layout");
    emit("emptyList",Collections.emptyList());
    emit("emptyMap",Collections.emptyMap());
    emit("emptySet",Collections.emptySet());
    emit("singletonList",Collections.singletonList("a"));
    emit("singletonMap",Collections.singletonMap("file","item"));
    emit("singletonSet",Collections.singleton("a"));
    emit("readonlyList",Collections.unmodifiableList(list));
    emit("readonlySet",Collections.unmodifiableSet(new LinkedHashSet<>(list)));
    emit("readonlyMap",Collections.unmodifiableMap(map));
    emit("syncList",Collections.synchronizedList(list));
    emit("deque", new ArrayDeque<>(list));
    emit("concurrentMap", new ConcurrentHashMap<>(map));
    emit("vector", new Vector<>(list));
    emit("copyOnWrite", new CopyOnWriteArrayList<>(list));
    emit("linkedMap", new LinkedHashMap<>(map));
    emit("linkedSet", new LinkedHashSet<>(list));
    emit("enumMap", new EnumMap<>(Map.of(Status.PENDING,"review")));
    emit("enumSet", EnumSet.of(Status.PENDING));
    emit("enumKey", new HashMap<>(Map.of(Status.PENDING,"review")));
    emit("longKey", new HashMap<>(Map.of(23L,"review")));
    emit("nullKey", Collections.singletonMap(null,"item"));
    emit("properties",new Properties());
    emit("atomic",new AtomicInteger(7));
    emit("bitSet",BitSet.valueOf(new byte[]{1,2}));
    emit("extendedList",new ReviewList());
    emit("nestedTimestamp",new Details("complete",ts));
    emit("nestedCalendar",new Details("complete",calendar));
    emit("nestedWrapped",new Details("complete",Collections.unmodifiableList(list)));
    emit("nestedVector",new Details("complete",new Vector<>(list)));
    var recursive = new ArrayList<>(); recursive.add("item"); recursive.add(recursive);
    emit("nestedCycle",new Details("complete",recursive));
    var opaque = new Opaque();
    emit("partialReview", new Review("In review","agent@example.test","test-token-813",opaque,ts,
        Collections.unmodifiableList(list),null));
    emit("repeatedOpaque", new Object[]{opaque,"after",opaque});
    emit("ambiguous",new Details("complete",new Ambiguous()));
    emit("nestedComparator",new Details("complete",new TreeMap<String,String>(Comparator.reverseOrder())));
    var mixed = new LinkedHashMap<Object,Object>();
    mixed.put(12,"numeric");
    mixed.put("12","text");
    mixed.put(Long.MAX_VALUE,"exact");
    mixed.put("token","test-token-813");
    emit("mixed",mixed);
    emit("nestedKeys",new Details("complete",Map.of(new Details("key",null),"private-value")));
    var secret = new LinkedHashMap<String,Object>();
    secret.put("secretNote",List.of("test-token-813"));
    secret.put("tokenCount",321);
    secret.put("public","ok");
    emit("nestedSecret",secret);
    emit("typedNull",new Details("complete", null));
    var properties = new Properties();
    properties.setProperty("category","invoice");
    emit("propertiesValue",properties);
  }
}
