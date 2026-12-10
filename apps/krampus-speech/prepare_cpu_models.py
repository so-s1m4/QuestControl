"""Expand the pinned OpenVoice graphs to native CPU float32 at image build time."""
import sys

import numpy as np
import onnx
from onnx import AttributeProto, TensorProto, numpy_helper


def expand_tensor(tensor):
    if tensor.data_type == TensorProto.FLOAT16:
        data = numpy_helper.to_array(tensor).astype(np.float32)
        tensor.CopyFrom(numpy_helper.from_array(data, tensor.name))


for path in sys.argv[1:]:
    model = onnx.load(path)
    graph = model.graph
    for parameter in graph.initializer:
        expand_tensor(parameter)
    for value in [*graph.input, *graph.output, *graph.value_info]:
        if value.type.tensor_type.elem_type == TensorProto.FLOAT16:
            value.type.tensor_type.elem_type = TensorProto.FLOAT
    for node in graph.node:
        for attribute in node.attribute:
            if attribute.type == AttributeProto.TENSOR:
                expand_tensor(attribute.t)
            if node.op_type == 'Cast' and attribute.name == 'to' and attribute.i == TensorProto.FLOAT16:
                attribute.i = TensorProto.FLOAT
    onnx.checker.check_model(model)
    onnx.save(model, path)
