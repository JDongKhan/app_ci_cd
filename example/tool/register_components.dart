// ShipFlow 接入脚本：
// 1. 从 .dart_tool/package_config.json 找出工作区内的本地包（组件）；
// 2. 从 .dart_tool/package_graph.json 读取包之间的依赖关系；
// 3. 读取各包 pubspec.yaml 里的 shipflow 字段（code / name / repo / app）；
// 4. 调用 POST /components/register 批量注册，再调用 POST /components/dependencies 同步依赖。
//
// 运行：dart run tool/register_components.dart --api http://localhost:3000/api
import 'dart:convert';
import 'dart:io';

const _defaultApi = 'http://localhost:3000/api';

Future<void> main(List<String> args) async {
  try {
    exitCode = await _run(args);
  } catch (error) {
    stderr.writeln('接入失败：$error');
    exitCode = 1;
  }
}

Future<int> _run(List<String> args) async {
  final options = _parseArgs(args);
  if (options.help) {
    _printUsage();
    return 0;
  }

  final exampleRoot = File.fromUri(Platform.script).parent.parent;
  final configFile = _locatePackageConfig(exampleRoot, options.config);
  if (configFile == null) {
    stderr.writeln('未找到 demo_app/.dart_tool/package_config.json。');
    stderr.writeln('请先在 example/demo_app 目录执行：');
    stderr.writeln('  flutter pub get');
    return 1;
  }

  final graphFile = options.graph != null
      ? File(options.graph!)
      : File(_join(configFile.parent.path, 'package_graph.json'));
  if (!graphFile.existsSync()) {
    stderr.writeln('未找到 ${graphFile.path}，请重新执行 flutter pub get。');
    return 1;
  }

  final config = _readJson(configFile);
  final graph = _readJson(graphFile);
  final workspaceRoot = configFile.parent.parent;

  final localPackages = <String, Directory>{};
  for (final item in _asList(config['packages'])) {
    final map = _asMap(item);
    final name = _asString(map['name']);
    final rootUri = _asString(map['rootUri']);
    if (name.isEmpty || rootUri.isEmpty) continue;
    // package_config 中 file: / http(s): 是外部依赖，相对路径才是工作区本地包
    if (rootUri.startsWith('file:') || rootUri.startsWith('http')) continue;
    localPackages[name] = Directory.fromUri(configFile.parent.uri.resolve(rootUri));
  }

  if (localPackages.isEmpty) {
    stderr.writeln('package_config.json 中没有找到工作区本地包。');
    return 1;
  }

  final missing = <String>[];
  final members = <_Member>[];
  for (final entry in localPackages.entries) {
    final fields = _readShipflowFields(entry.value);
    final code = (fields['code'] ?? '').trim();
    final isWorkspaceRoot = _samePath(entry.value.path, workspaceRoot.path);
    if (code.isEmpty) {
      // 工作区根可以只是容器；组件包缺少标识时必须提示
      if (!isWorkspaceRoot) {
        missing.add(_relative(entry.value.path, workspaceRoot.path));
      }
      continue;
    }
    members.add(
      _Member(
        packageName: entry.key,
        code: code,
        name: (fields['name'] ?? '').trim(),
        repo: (fields['repo'] ?? '').trim(),
        isApp: (fields['app'] ?? '').trim().toLowerCase() == 'true',
      ),
    );
  }

  if (missing.isNotEmpty) {
    stderr.writeln('以下 pubspec.yaml 缺少 shipflow.code，请先补充后再执行：');
    for (final path in missing) {
      stderr.writeln('  - $path');
    }
    stderr.writeln('''
示例：
shipflow:
  code: com.demo.order
  name: 订单
  repo: git@example.com:demo/demo_order.git''');
    return 1;
  }

  final graphDependencies = <String, List<String>>{};
  for (final item in _asList(graph['packages'])) {
    final map = _asMap(item);
    final name = _asString(map['name']);
    if (name.isEmpty) continue;
    graphDependencies[name] = _asList(map['dependencies'])
        .map(_asString)
        .where((value) => value.isNotEmpty)
        .toList();
  }

  final appMembers = members.where((member) => member.isApp).toList();
  if (appMembers.isEmpty) {
    stderr.writeln('未找到主工程：请在主工程 pubspec.yaml 的 shipflow 中设置 app: true。');
    return 1;
  }
  if (appMembers.length > 1) {
    stderr.writeln(
      '发现多个主工程：${appMembers.map((member) => member.packageName).join('、')}，'
      '只能保留一个 app: true。',
    );
    return 1;
  }

  final app = appMembers.single;
  final codeByPackage = <String, String>{
    for (final member in members) member.packageName: member.code,
  };

  final apps = [
    ...members.where((member) => member.isApp),
    ...members.where((member) => !member.isApp),
  ].map((member) => {
        'name': member.displayName,
        'code': member.code,
        'repo': member.repo.isEmpty
            ? 'git@example.com:demo/${member.packageName}.git'
            : member.repo,
        'platform': 'flutter',
        'isComponent': !member.isApp,
        // 组件挂到主工程下，应用详情里会作为子组件展示
        if (!member.isApp) 'parentCode': app.code,
      }).toList();

  final components = members
      .where((member) => !member.isApp)
      .map((member) {
        final dependencyCodes = <String>[];
        for (final dependency in graphDependencies[member.packageName] ?? <String>[]) {
          final code = codeByPackage[dependency];
          if (code == null || code == member.code || code == app.code) continue;
          if (!dependencyCodes.contains(code)) dependencyCodes.add(code);
        }
        return {
          'componentCode': member.code,
          'dependencyCodes': dependencyCodes,
        };
      })
      .toList();

  // 主工程直接依赖的组件（其余组件只作为传递依赖写依赖边）
  final appComponentCodes = <String>[];
  for (final dependency in graphDependencies[app.packageName] ?? <String>[]) {
    final code = codeByPackage[dependency];
    if (code == null || code == app.code) continue;
    if (!appComponentCodes.contains(code)) appComponentCodes.add(code);
  }

  stdout.writeln('工作区本地包：${members.map((member) => member.packageName).join('、')}');
  stdout.writeln('主工程：${app.packageName}（${app.code}）');

  final registerPayload = {'apps': apps};
  final dependenciesPayload = {
    'appCode': app.code,
    'appComponentCodes': appComponentCodes,
    'components': components,
  };

  if (options.dryRun) {
    stdout.writeln('\n[dry-run] POST /components/register');
    stdout.writeln(const JsonEncoder.withIndent('  ').convert(registerPayload));
    stdout.writeln('\n[dry-run] POST /components/dependencies');
    stdout.writeln(const JsonEncoder.withIndent('  ').convert(dependenciesPayload));
    return 0;
  }

  final registered = await _postJson(
    '${options.api}/components/register',
    registerPayload,
    options.token,
  );
  final created = _asList(_asMap(registered)['created']);
  final skipped = _asList(_asMap(registered)['skipped']);
  stdout.writeln('\n注册完成：新增 ${created.length} 个，跳过 ${skipped.length} 个');
  for (final item in created) {
    final map = _asMap(item);
    stdout.writeln(
      '  + ${_asString(map['name'])}（${_asString(map['code'])}，'
      '${map['isComponent'] == true ? '组件' : '应用'}）',
    );
  }
  for (final item in skipped) {
    final map = _asMap(item);
    stdout.writeln(
      '  - ${_asString(map['name']).isEmpty ? _asString(map['code']) : _asString(map['name'])}'
      '（${_asString(map['code'])}）：${_asString(map['reason'])}',
    );
  }
  final warnings = _asList(_asMap(registered)['warnings']);
  for (final item in warnings) {
    final map = _asMap(item);
    stdout.writeln(
      '  ! ${_asString(map['code'])}：${_asString(map['reason'])}',
    );
  }

  final synced = _asMap(
    await _postJson(
      '${options.api}/components/dependencies',
      dependenciesPayload,
      options.token,
    ),
  );
  stdout.writeln('\n依赖同步完成：新增 ${synced['added'] ?? 0} 条关系');
  final skippedCodes = _asList(synced['skipped']).map(_asString).toList();
  if (skippedCodes.isNotEmpty) {
    stdout.writeln('  未注册已跳过：${skippedCodes.join('、')}');
  }
  stdout.writeln('  当前 ${_asString(synced['appCode'])} 共 ${_asList(synced['components']).length} 个组件');
  return 0;
}

Options _parseArgs(List<String> args) {
  final options = Options(
    api: _defaultApi,
    token: Platform.environment['SHIPFLOW_TOKEN'] ?? '',
  );

  for (var index = 0; index < args.length; index += 1) {
    final arg = args[index];
    String next() {
      if (index + 1 >= args.length) {
        throw ArgumentError('参数 $arg 缺少取值');
      }
      index += 1;
      return args[index];
    }

    switch (arg) {
      case '--api':
        options.api = next();
      case '--config':
        options.config = next();
      case '--graph':
        options.graph = next();
      case '--token':
        options.token = next();
      case '--dry-run':
        options.dryRun = true;
      case '--help':
      case '-h':
        options.help = true;
      default:
        throw ArgumentError('未知参数：$arg');
    }
  }

  options.api = options.api.replaceAll(RegExp(r'/+$'), '');
  return options;
}

void _printUsage() {
  stdout.writeln('''
用法：dart tool/register_components.dart [选项]

选项：
  --api <url>      ShipFlow API 地址，默认 $_defaultApi
  --config <file>  package_config.json 路径，默认 demo_app/.dart_tool（不做回退）
  --graph <file>   package_graph.json 路径，默认与 package_config.json 同目录
  --token <token>  访问令牌（接口开启鉴权时使用），默认读取环境变量 SHIPFLOW_TOKEN
  --dry-run        只打印请求体，不调用接口
  -h, --help       显示帮助

说明：
  package_config.json / package_graph.json 由 `flutter pub get` 自动生成，无需手工维护；
  主工程（工作区根 demo_app）与各组件在 pubspec.yaml 的 shipflow 字段中声明
  code（必填）、name、repo，主工程额外声明 app: true。
''');
}

File? _locatePackageConfig(Directory exampleRoot, String? explicit) {
  if (explicit != null && explicit.isNotEmpty) {
    final file = File(explicit);
    return file.existsSync() ? file : null;
  }

  final file = File(
    _join(exampleRoot.path, 'demo_app', '.dart_tool', 'package_config.json'),
  );
  return file.existsSync() ? file : null;
}

Map<String, String> _readShipflowFields(Directory directory) {
  final file = File(_join(directory.path, 'pubspec.yaml'));
  if (!file.existsSync()) return const {};

  final lines = file.readAsLinesSync();
  for (var index = 0; index < lines.length; index += 1) {
    final line = lines[index];
    if (!line.startsWith('shipflow:')) continue;

    final rest = line.substring('shipflow:'.length).trim();
    final fields = <String, String>{};
    if (rest.startsWith('{') && rest.endsWith('}')) {
      for (final part in rest.substring(1, rest.length - 1).split(',')) {
        final separator = part.indexOf(':');
        if (separator <= 0) continue;
        fields[part.substring(0, separator).trim()] =
            _unquote(part.substring(separator + 1).trim());
      }
      return fields;
    }

    for (var child = index + 1; child < lines.length; child += 1) {
      final nested = lines[child];
      if (nested.trim().isEmpty) continue;
      if (!nested.startsWith(' ') && !nested.startsWith('\t')) break;
      final separator = nested.indexOf(':');
      if (separator < 0) continue;
      fields[nested.substring(0, separator).trim()] =
          _unquote(nested.substring(separator + 1).trim());
    }
    return fields;
  }

  return const {};
}

String _unquote(String value) {
  if (value.length >= 2) {
    final first = value[0];
    final last = value[value.length - 1];
    if ((first == '"' && last == '"') || (first == "'" && last == "'")) {
      return value.substring(1, value.length - 1);
    }
  }
  return value;
}

Future<dynamic> _postJson(String url, Object body, String token) async {
  final client = HttpClient();
  try {
    final request = await client.postUrl(Uri.parse(url));
    request.headers.contentType = ContentType.json;
    if (token.isNotEmpty) {
      request.headers.set(HttpHeaders.authorizationHeader, 'Bearer $token');
    }
    request.add(utf8.encode(jsonEncode(body)));

    final response = await request.close();
    final text = await response.transform(utf8.decoder).join();
    if (response.statusCode < 200 || response.statusCode >= 300) {
      throw HttpException('调用 $url 失败（${response.statusCode}）：$text');
    }
    return text.isEmpty ? null : jsonDecode(text);
  } finally {
    client.close();
  }
}

Map<String, dynamic> _readJson(File file) {
  final decoded = jsonDecode(file.readAsStringSync());
  if (decoded is! Map<String, dynamic>) {
    throw FormatException('${file.path} 不是合法的 JSON 对象');
  }
  return decoded;
}

List<dynamic> _asList(dynamic value) => value is List ? value : const [];

Map<String, dynamic> _asMap(dynamic value) =>
    value is Map<String, dynamic> ? value : const {};

String _asString(dynamic value) => value is String ? value : '';

String _join(String a, String b, [String? c, String? d]) =>
    [a, b, if (c != null) c, if (d != null) d].join(Platform.pathSeparator);

String _relative(String path, String root) {
  if (path.startsWith(root)) {
    final relative = path.substring(root.length);
    return relative.startsWith(Platform.pathSeparator)
        ? relative.substring(1)
        : relative;
  }
  return path;
}

bool _samePath(String a, String b) {
  String normalize(String value) {
    final trimmed = value.replaceAll(RegExp(r'[/\\]+$'), '');
    return Platform.isWindows ? trimmed.toLowerCase() : trimmed;
  }

  return normalize(Directory(a).absolute.path) ==
      normalize(Directory(b).absolute.path);
}

class Options {
  Options({required this.api, this.token = ''});

  String api;
  String token;
  String? config;
  String? graph;
  bool dryRun = false;
  bool help = false;
}

class _Member {
  _Member({
    required this.packageName,
    required this.code,
    required this.name,
    required this.repo,
    required this.isApp,
  });

  final String packageName;
  final String code;
  final String name;
  final String repo;
  final bool isApp;

  String get displayName => name.isEmpty ? packageName : name;
}
