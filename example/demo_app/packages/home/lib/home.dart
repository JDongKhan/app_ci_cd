import 'package:demo_base_widgets/base_widgets.dart';
import 'package:flutter/material.dart';

/// 首页模块：只依赖基础组件，不依赖订单 / 我的
class HomePage extends StatelessWidget {
  const HomePage({super.key});

  @override
  Widget build(BuildContext context) {
    return const BasePageScaffold(
      title: '首页',
      child: Text('首页内容占位：与订单、我的互不依赖'),
    );
  }
}
