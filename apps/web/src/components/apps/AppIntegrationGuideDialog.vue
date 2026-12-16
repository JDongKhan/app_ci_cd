<script setup lang="ts">
defineProps<{
  modelValue: boolean;
}>();

const emit = defineEmits<{
  "update:modelValue": [value: boolean];
}>();

const baseUrl = (
  /^https?:/i.test(__API_BASE_URL__)
    ? __API_BASE_URL__
    : `${window.location.origin}${__API_BASE_URL__}`
).replace(/\/+$/, "");
</script>

<template>
  <el-dialog
    :model-value="modelValue"
    title="接入引导"
    width="760px"
    append-to-body
    destroy-on-close
    class="guide-dialog"
    @update:model-value="emit('update:modelValue', $event)"
  >
    <div class="guide-body">
      <p class="guide-intro">
        接入接口与组件依赖同步接口一致，免登录调用；所有接口按 <code>code</code>
        判重，已注册的应用或组件会自动跳过，脚本可以重复执行。
      </p>

      <section class="guide-step">
        <h4><span class="step-no">1</span>批量注册主工程与组件</h4>
        <p class="guide-note">
          一次提交项目内所有应用与组件。<code>isComponent</code> 为
          <code>false</code> 表示主工程，缺省为组件；<code>artifactType</code>
          不传时按平台取默认值（android → apk、ios → ipa、server → jar、web → war）。
          组件可传 <code>parentCode</code>（父应用 code），设置后会在应用详情里作为子组件展示。
        </p>
        <pre class="code-block">POST {{ baseUrl }}/components/register
Content-Type: application/json

{
  "apps": [
    {
      "name": "主工程",
      "code": "com.my.example",
      "repo": "git@example.com:demo/demo_app.git",
      "platform": "flutter",
      "isComponent": false
    },
    {
      "name": "订单",
      "code": "com.demo.order",
      "repo": "git@example.com:demo/demo_order.git",
      "platform": "flutter",
      "parentCode": "com.my.example"
    },
    {
      "name": "基础组件",
      "code": "com.demo.base_widgets",
      "repo": "git@example.com:demo/demo_base_widgets.git",
      "platform": "flutter",
      "parentCode": "com.my.example"
    }
  ]
}</pre>
        <p class="guide-note">
          已存在（code 重复）或同名同平台的应用会出现在响应
          <code>skipped</code> 中并注明原因，其余正常写入 <code>created</code>：
        </p>
        <pre class="code-block">{
  "created": [
    { "id": "...", "code": "com.demo.order", "name": "订单", "platform": "flutter", "isComponent": true }
  ],
  "skipped": [
    { "code": "com.my.example", "name": "主工程", "reason": "已注册（code 重复），已跳过" }
  ]
}</pre>
      </section>

      <section class="guide-step">
        <h4><span class="step-no">2</span>同步组件依赖关系</h4>
        <p class="guide-note">
          按宿主应用 <code>appCode</code> 提交组件及其依赖。<code>appComponentCodes</code>
          声明主工程直接依赖的组件，未列出的组件只作为传递依赖，不会生成主工程直连；
          接口只新增缺失的关系，不删除未声明的关系；未注册或已下线的组件会跳过并在
          <code>skipped</code> 中返回。
        </p>
        <pre class="code-block">POST {{ baseUrl }}/components/dependencies
Content-Type: application/json

{
  "appCode": "com.my.example",
  "appComponentCodes": ["com.demo.order", "com.demo.mine", "com.demo.home"],
  "components": [
    { "componentCode": "com.demo.order", "dependencyCodes": ["com.demo.base_widgets"] },
    { "componentCode": "com.demo.mine", "dependencyCodes": ["com.demo.base_widgets"] },
    { "componentCode": "com.demo.home", "dependencyCodes": ["com.demo.base_widgets"] },
    { "componentCode": "com.demo.base_widgets", "dependencyCodes": [] }
  ]
}</pre>
      </section>

      <section class="guide-step">
        <h4><span class="step-no">3</span>可选：同步组件版本与查询</h4>
        <pre class="code-block">POST {{ baseUrl }}/components/version
Content-Type: application/json

{
  "appCode": "com.my.example",
  "componentCode": "com.demo.order",
  "version": "1.0.0"
}</pre>
        <pre class="code-block">GET {{ baseUrl }}/components?appCode=com.my.example</pre>
      </section>

      <section class="guide-step">
        <h4><span class="step-no">4</span>用 example 工作区一键接入</h4>
        <p class="guide-note">
          <code>example/demo_app</code> 是 Dart 工作区根（主工程 + 订单 / 我的 / 首页 / 基础组件）。
          在 demo_app 下执行 <code>flutter pub get</code> 后，会在
          <code>demo_app/.dart_tool</code> 自动生成
          <code>package_config.json</code> 与 <code>package_graph.json</code>；
          脚本只读该目录，不做回退。随后按组件与依赖调用上面的接口。
        </p>
        <pre class="code-block">cd example/demo_app
flutter pub get
cd ..
dart tool/register_components.dart --api {{ baseUrl }}</pre>
        <p class="guide-note">
          主工程与组件的项目标识在各自 <code>pubspec.yaml</code> 的
          <code>shipflow</code> 字段声明，主工程额外标记 <code>app: true</code>；
          未配置 <code>shipflow.code</code> 的包会在执行时列出并中止：
        </p>
        <pre class="code-block"># 组件 pubspec.yaml
shipflow:
  code: com.demo.order
  name: 订单
  repo: git@example.com:demo/demo_order.git

# 主工程 pubspec.yaml
shipflow:
  code: com.my.example
  app: true</pre>
        <p class="guide-note">
          支持 <code>--dry-run</code> 只打印请求体不调用接口；如网关开启了鉴权，可追加
          <code>--token &lt;access_token&gt;</code>。
        </p>
      </section>
    </div>

    <template #footer>
      <el-button type="primary" @click="emit('update:modelValue', false)">知道了</el-button>
    </template>
  </el-dialog>
</template>

<style scoped>
.guide-body {
  display: flex;
  flex-direction: column;
  gap: 18px;
  max-height: 64vh;
  overflow-y: auto;
  padding-right: 4px;
}

.guide-intro {
  margin: 0;
  padding: 10px 12px;
  border: 1px solid var(--line);
  border-radius: 8px;
  background: #f7f9fc;
  color: var(--ink-2);
  font-size: 12.5px;
  line-height: 1.7;
}

.guide-step h4 {
  display: flex;
  align-items: center;
  gap: 8px;
  margin: 0 0 8px;
  font-size: 13.5px;
}

.step-no {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 20px;
  height: 20px;
  border-radius: 50%;
  background: rgba(30, 95, 208, 0.1);
  color: #1a52b8;
  font-size: 11px;
  font-weight: 700;
}

.guide-note {
  margin: 0 0 8px;
  color: var(--muted);
  font-size: 12px;
  line-height: 1.7;
}

.guide-note code,
.guide-intro code {
  padding: 1px 5px;
  border-radius: 4px;
  background: #eef2f7;
  color: var(--ink-2);
  font-family: "JetBrains Mono", ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
  font-size: 11px;
}

.code-block {
  margin: 0 0 10px;
  padding: 10px 12px;
  border: 1px solid var(--line);
  border-radius: 8px;
  background: #0f172a;
  color: #e2e8f0;
  font-family: "JetBrains Mono", ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
  font-size: 11px;
  line-height: 1.65;
  overflow-x: auto;
  white-space: pre;
}
</style>
