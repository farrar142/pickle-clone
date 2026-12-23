import os
import sys
import time

import pytest

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

CPU_LIMIT = float(os.environ.get("TEST_CPU_LIMIT", "1.0"))


@pytest.hookimpl(wrapper=True)
def pytest_runtest_call(item):
    started = time.process_time()
    yield
    spent = time.process_time() - started
    if CPU_LIMIT and spent > CPU_LIMIT:
        pytest.fail(f"시험 본문이 CPU {spent:.2f}초를 썼다(한도 {CPU_LIMIT}초)")
