import 'package:demo_base_widgets/base_widgets.dart';
import 'package:flutter/material.dart';

/// 订单模块：只依赖基础组件，不依赖首页 / 我的
class OrderPage extends StatelessWidget {
  const OrderPage({super.key});

  @override
  Widget build(BuildContext context) {
    return const BasePageScaffold(
      title: '订单',
      child: Text('订单列表占位：接入 ShipFlow 后可按组件独立合并与打包'),
    );
  }
}
