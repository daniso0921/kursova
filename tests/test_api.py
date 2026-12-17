import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

from fastapi.testclient import TestClient

from server import main


class ApiTests(unittest.TestCase):
    def setUp(self):
        directory = self.enterContext(tempfile.TemporaryDirectory())
        self.enterContext(patch.object(main, "DATABASE", Path(directory) / "test.sqlite3"))
        self.client = self.enterContext(TestClient(main.app))

    def account(self, email="test@example.test"):
        result = self.client.post("/api/auth/register", json={"email": email, "password": "valid-test-password"})
        self.assertEqual(result.status_code, 201)
        return {"Authorization": f"Bearer {result.json()['token']}"}

    def sync(self, headers, operations=(), cursor=0):
        return self.client.post("/api/sync", json={"cursor": cursor, "operations": list(operations)}, headers=headers)

    def test_registration_and_duplicate_email(self):
        self.account()
        result = self.client.post("/api/auth/register", json={"email": "TEST@example.test", "password": "valid-test-password"})
        self.assertEqual(result.status_code, 409)

    def test_invalid_registration(self):
        for credentials in [
            {"email": "invalid", "password": "valid-test-password"},
            {"email": "test@example.test", "password": " " * 8},
        ]:
            with self.subTest(credentials=credentials):
                self.assertEqual(self.client.post("/api/auth/register", json=credentials).status_code, 422)

    def test_login_and_logout(self):
        first = self.account()
        self.assertEqual(self.client.post("/api/auth/login", json={"email": "test@example.test", "password": "wrong-password"}).status_code, 401)
        login = self.client.post("/api/auth/login", json={"email": "test@example.test", "password": "valid-test-password"})
        self.assertEqual(login.status_code, 200)
        second = {"Authorization": f"Bearer {login.json()['token']}"}
        self.assertEqual(self.client.post("/api/auth/logout", headers=first).status_code, 200)
        self.assertEqual(self.sync(first).status_code, 401)
        self.assertEqual(self.sync(second).status_code, 200)

    def test_rejects_invalid_authorization(self):
        self.assertEqual(self.sync({"Authorization": "Bearer invalid"}).status_code, 401)

    def test_idempotency(self):
        headers = self.account()
        operation = {"id": "op-1", "habitId": "habit", "kind": "create", "name": "Read"}
        first = self.sync(headers, [operation]).json()
        retry = self.sync(headers, [operation], first["cursor"]).json()
        self.assertEqual(first["cursor"], retry["cursor"])
        self.assertEqual(len(self.sync(headers).json()["changes"]), 1)

    def test_isolation(self):
        first, other = self.account(), self.account("other@example.test")
        self.assertEqual(self.sync(first, [{"id": "c", "habitId": "habit", "kind": "create", "name": "Read"}]).status_code, 200)
        self.assertEqual(self.sync(other).json()["changes"], [])

    def test_distinct_days_survive(self):
        headers = self.account()
        self.sync(headers, [{"id": "c", "habitId": "habit", "kind": "create", "name": "Read"}])
        for day in ("2026-12-09", "2026-12-10"):
            self.assertEqual(self.sync(headers, [{"id": "o-" + day, "habitId": "habit", "kind": "mark", "day": day, "completed": True}]).status_code, 200)
        self.assertEqual(self.sync(headers).json()["changes"][0]["completedDates"], ["2026-12-09", "2026-12-10"])

    def test_deleted_habit_does_not_return(self):
        headers = self.account()
        self.sync(headers, [
            {"id": "c", "habitId": "habit", "kind": "create", "name": "Read"},
            {"id": "d", "habitId": "habit", "kind": "delete"},
        ])
        result = self.sync(headers, [{"id": "r", "habitId": "habit", "kind": "rename", "name": "Stale"}])
        self.assertTrue(result.json()["changes"][0]["deleted"])

    def test_date_and_batch_limits(self):
        headers = self.account()
        self.sync(headers, [{"id": "c", "habitId": "habit", "kind": "create", "name": "Read"}])
        operation = {"id": "mark", "habitId": "habit", "kind": "mark", "completed": True}
        for date in ("2026-2-02", "2026-02-30", "2026-01-01T00:00:00"):
            with self.subTest(date=date):
                self.assertEqual(self.sync(headers, [{**operation, "day": date}]).status_code, 422)
        self.assertEqual(self.sync(headers, [{**operation, "day": "2099-01-01"}]).status_code, 200)
        self.assertEqual(self.sync(headers, [{**operation, "day": "2026-01-01"}] * 101).status_code, 422)

    def test_cors_from_local_metro(self):
        for origin, status in (("http://localhost:8081", 200), ("https://example.test", 400)):
            with self.subTest(origin=origin):
                response = self.client.options("/api/sync", headers={
                    "Origin": origin,
                    "Access-Control-Request-Method": "POST",
                    "Access-Control-Request-Headers": "authorization,content-type",
                })
                self.assertEqual(response.status_code, status)


if __name__ == "__main__":
    unittest.main()
