import { randomUUID } from "node:crypto";
import mongoose from "mongoose";
import Order from "../Schema/Order.js";
import Menu from "../Schema/Menu.js";

export const createOrder = async (req, res) => {
    try {
        const { orderItems, deliveryAddress, paymentMethod } = req.body;

        if (!Array.isArray(orderItems) || orderItems.length === 0) {
            return res.status(400).json({
                success: false,
                message: "Please provide at least one order item",
            });
        }

        if (!deliveryAddress || !deliveryAddress.trim()) {
            return res.status(400).json({
                success: false,
                message: "Please provide a delivery address",
            });
        }

        const validPaymentMethods = ["Cash On Delivery", "Online", "JazzCash", "EasyPaisa"];

        if (paymentMethod && !validPaymentMethods.includes(paymentMethod)) {
            return res.status(400).json({
                success: false,
                message: "Invalid payment method",
            });
        }

        const demoWallet = ["JazzCash", "EasyPaisa"].includes(paymentMethod);
        if (demoWallet && process.env.ENABLE_DEMO_PAYMENTS !== "true") {
            return res.status(503).json({ success: false, message: "Demo payments are disabled" });
        }
        let calculatedTotal = 0;
        const verifiedOrderItems = [];

        for (const item of orderItems) {
            if (!item.menuItem || !mongoose.Types.ObjectId.isValid(item.menuItem)) {
                return res.status(400).json({
                    success: false,
                    message: "Invalid menu item ID",
                });
            }

            if (!Number.isInteger(item.quantity) || item.quantity < 1) {
                return res.status(400).json({
                    success: false,
                    message: "Quantity must be a positive integer",
                });
            }

            const menuItem = await Menu.findById(item.menuItem);

            if (!menuItem) {
                return res.status(404).json({
                    success: false,
                    message: `Menu item not found: ${item.menuItem}`,
                });
            }

            if (!menuItem.isAvailable) {
                return res.status(400).json({
                    success: false,
                    message: `Item '${menuItem.name}' is currently unavailable`,
                });
            }

            const itemTotal = menuItem.price * item.quantity;
            calculatedTotal += itemTotal;

            verifiedOrderItems.push({
                menuItem: menuItem._id,
                quantity: item.quantity,
                price: menuItem.price,
            });
        }

        const order = await Order.create({
            user: req.user._id,
            orderItems: verifiedOrderItems,
            totalAmount: calculatedTotal + 150,
            deliveryAddress: deliveryAddress.trim(),
            paymentMethod: paymentMethod || "Online",
            paymentMode: demoWallet ? "demo" : "none",
            demoPaymentReference: demoWallet ? `DEMO-${randomUUID()}` : null,
        });

        return res.status(201).json({
            success: true,
            message: demoWallet ? "Demo payment recorded; no money transferred" : "Order placed successfully",
            order,
        });
    } catch (error) {
        console.log(error);
        return res.status(500).json({
            success: false,
            message: "Something went wrong while creating order",
        });
    }
};

export const getUserOrders = async (req, res) => {
    try {
        const orders = await Order.find({ user: req.user._id })
            .populate("orderItems.menuItem")
            .sort({ createdAt: -1 });

        return res.status(200).json({
            success: true,
            count: orders.length,
            orders,
        });
    } catch (error) {
        console.log(error);
        return res.status(500).json({
            success: false,
            message: "Something went wrong while fetching your orders",
        });
    }
};

export const getAllOrders = async (req, res) => {
    try {
        const orders = await Order.find()
            .populate("user", "name email")
            .populate("orderItems.menuItem")
            .sort({ createdAt: -1 });

        return res.status(200).json({
            success: true,
            count: orders.length,
            orders,
        });
    } catch (error) {
        console.log(error);
        return res.status(500).json({
            success: false,
            message: "Something went wrong while fetching all orders",
        });
    }
};

export const updateOrderStatus = async (req, res) => {
    try {
        const { orderStatus, confirmCashReceived } = req.body;

        const validStatuses = [
            "Pending",
            "Preparing",
            "Ready",
            "Completed",
            "Cancelled",
        ];

        if (!mongoose.Types.ObjectId.isValid(req.params.id)) {
            return res.status(400).json({
                success: false,
                message: "Invalid order ID",
            });
        }

        if (confirmCashReceived !== true && !validStatuses.includes(orderStatus)) {
            return res.status(400).json({
                success: false,
                message: "Invalid or missing order status",
            });
        }

        const existing = await Order.findById(req.params.id);
        if (!existing) return res.status(404).json({ success: false, message: "Order not found" });
        const changes = {};
        if (confirmCashReceived === true) {
            if (existing.paymentMethod !== "Cash On Delivery" || existing.orderStatus === "Cancelled") {
                return res.status(400).json({ success: false, message: "Cash confirmation is only available for non-cancelled cash orders" });
            }
            changes.paymentStatus = "Paid";
        } else {
            if (orderStatus === "Completed" && existing.paymentStatus !== "Paid" && !(existing.paymentMode === "demo" && existing.demoPaymentReference)) {
                return res.status(409).json({ success: false, message: "Confirm payment before completing the order" });
            }
            changes.orderStatus = orderStatus;
        }
        const order = await Order.findOneAndUpdate(
            { _id: existing._id, orderStatus: existing.orderStatus, paymentStatus: existing.paymentStatus },
            { $set: changes }, { new: true, runValidators: true }
        );
        if (!order) return res.status(409).json({ success: false, message: "Order changed; refresh and retry" });

        return res.status(200).json({
            success: true,
            message: "Order status updated successfully",
            order,
        });
    } catch (error) {
        console.log(error);
        return res.status(500).json({
            success: false,
            message: "Something went wrong while updating order status",
        });
    }
};

export const getOrderById = async (req, res) => {
    try {
        const { id } = req.params;

        if (!mongoose.Types.ObjectId.isValid(id)) {
            return res.status(400).json({
                success: false,
                message: "Invalid order ID",
            });
        }

        const order = await Order.findById(id)
            .populate("user", "name email")
            .populate("orderItems.menuItem");

        if (!order) {
            return res.status(404).json({
                success: false,
                message: "Order not found",
            });
        }

        const isManagerUser =
            req.user.role?.toLowerCase() === "manager";

        if (
            !isManagerUser &&
            order.user._id.toString() !== req.user._id.toString()
        ) {
            return res.status(403).json({
                success: false,
                message: "You are not authorized to view this order",
            });
        }

        return res.status(200).json({
            success: true,
            order,
        });
    } catch (error) {
        console.log("Get order by ID error:", error);

        return res.status(500).json({
            success: false,
            message: "Something went wrong while fetching order details",
        });
    }
};