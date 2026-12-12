import 'package:demo_base_widgets/base_widgets.dart';
import 'package:flutter/material.dart';

/// 我的模块：只依赖基础组件，不依赖首页 / 订单
class MinePage extends StatelessWidget {
  const MinePage({super.key});

  @override
  Widget build(BuildContext context) {
    return const BasePageScaffold(
      title: '我的',
      child: Text('个人中心占位：模块之间没有横向依赖'),
    );
  }
}
